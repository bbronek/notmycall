import { documentLine } from './completion.js';
import { sourceFields } from './consult.js';
import type { CheckResult, FindResult, GapsResult, RecordResult, WhoResult, WithFollowUps } from './engine.js';
import type { BranchCheck, SlackProof, UndecidedArea } from './ci.js';
import type { Commit } from './git.js';
import type { GuideTopic } from './guide.js';
import type {
  BranchChanges,
  ChainLink,
  DecisionCommits,
  DecisionDiff,
  DecisionStory,
  DecisionSummary,
  Fact,
  PathHistory,
  RefRange,
} from './history.js';
import { toFields } from './record.js';
import { foundDecision } from './search.js';
import { text } from './texts.js';
import type {
  AgentAnswer,
  AgentDecider,
  Area,
  AskResult,
  Decision,
  DecideSource,
  FoundSource,
  Related,
  Ticket,
} from './types.js';
import { isoTime } from './values.js';

export type Flat = Record<string, unknown>;

function followUp({ id, question, decision, decidedBy, decidedAt, file }: Decision): Flat {
  return { id, question, decision, decided_by: decidedBy, decided_at: decidedAt, file };
}

export function flatResult<T>(result: WithFollowUps<T>, flatten: (result: T) => Flat): Flat {
  return { ...flatten(result), open_follow_ups: result.openFollowUps.map(followUp) };
}

function listed({ id, state, question, decision, origin, decidedBy, decidedAt, file, reviewDue, score }: Related): Flat {
  return {
    id,
    state,
    question,
    decision,
    origin,
    decided_by: decidedBy,
    decided_at: decidedAt,
    file,
    review_due: reviewDue ?? false,
    score,
  };
}

const listedSources = (sources: FoundSource[] | undefined) => sources && { sources: sources.map(sourceFields) };

const commit = ({ sha, at, author, subject }: Commit): Flat => ({ sha, at, author, subject });

export function whyResult(paths: PathHistory[], today: string): Flat {
  const decided = (decisions: Decision[]) => decisions.map((decision) => listed(foundDecision(decision, today)));
  const named = paths.some(({ sources = [] }) => sources.length > 0);
  const found =
    named ||
    paths.some(({ decisions, questions = [], committed }) => decisions.length + questions.length + committed.length > 0);
  const status = found ? 'found' : 'none';
  return {
    status,
    paths: paths.map(({ path, decisions, questions, sources, commits, committed, git }) => ({
      path,
      decisions: decided(decisions),
      ...(questions?.length ? { questions: questions.map(listed) } : {}),
      ...listedSources(sources),
      commits: commits.map(({ decisions: ids, ...rest }) => ({ ...commit(rest), decisions: ids })),
      committed: decided(committed),
      git,
    })),
    next: text(named ? 'next.found_sources' : `next.${status}`),
  };
}

export function branchResult(base: string, { start, added, changed, archives }: BranchChanges, today: string): Flat {
  const entry = (change: 'added' | 'changed') => (decision: Decision) => ({
    ...listed(foundDecision(decision, today)),
    change,
    awaiting: decision.awaiting,
  });
  const decisions = [...added.map(entry('added')), ...changed.map(entry('changed'))];
  const status = decisions.length > 0 ? 'found' : 'none';
  return { status, base, start, decisions, archives, next: text(`next.${status}`) };
}

/** An answer that its document does not say yet, with a line to add to the document. */
export function listedUndocumented(decision: Decision): Flat {
  const { id, question, origin, file } = decision;
  return { id, question, decision: decision.decision, origin, file, line_to_add: documentLine(decision) };
}

interface CiOutcome {
  check: BranchCheck;
  proofs?: SlackProof[];
  required: Area[];
  undecided: UndecidedArea[];
  failed: boolean;
}

export function ciResult({ check, proofs, required, undecided, failed }: CiOutcome, today: string): Flat {
  const entry = (decision: Decision) => ({
    ...listed(foundDecision(decision, today)),
    via: decision.via,
    accountable: decision.accountable ?? null,
    awaiting: decision.awaiting ?? null,
  });
  const { base, mergeBase, waiting, followUps, unverified, verifiable, undocumented, configFiles, archives } = check;
  const found = waiting.length + unverified.length + verifiable.length > 0 ? 'found' : 'none';
  return {
    status: found,
    base,
    start: mergeBase,
    waiting: waiting.map(entry),
    follow_ups: followUps.map(entry),
    unverified: unverified.map(entry),
    slack: verifiable.map(entry),
    ...(undocumented.length === 0 ? {} : { undocumented: undocumented.map(listedUndocumented) }),
    config_files: configFiles,
    archives,
    required_areas: required.map(({ name }) => name),
    undecided_areas: undecided,
    ...(proofs === undefined
      ? {}
      : { verify: proofs.map(({ id, file, problem }) => ({ id, file: file ?? null, problem: problem ?? null })) }),
    failed,
    next: text(`next.${found}`),
  };
}

export function diffResult(range: RefRange, diff: DecisionDiff, today: string): Flat {
  const { fromCommit, toCommit, changes, moved } = diff;
  const decisions = changes.map(({ change, decision }) => ({
    ...listed(foundDecision(decision, today)),
    change,
    awaiting: decision.awaiting,
    superseded_by: decision.supersededBy,
  }));
  const status = decisions.length > 0 ? 'found' : 'none';
  return {
    status,
    from: range.from,
    to: range.to ?? null,
    from_commit: fromCommit.sha,
    to_commit: toCommit?.sha ?? null,
    decisions,
    moved: moved.map(({ id, fromFile, toFile }) => ({ id, from_file: fromFile, to_file: toFile })),
    next: text(`next.${status}`),
  };
}

function chainResult(chain: ChainLink[]): Flat[] {
  return chain.map(({ decision, recordedIn }) => ({
    ...followUp(decision),
    state: decision.status,
    superseded_by: decision.supersededBy,
    commit: recordedIn && commit(recordedIn),
  }));
}

export function showResult(
  { decision, commit: at }: { decision: Decision; commit?: Commit },
  ref: string | undefined,
  chain: ChainLink[],
): Flat {
  return {
    status: 'decision',
    id: decision.id,
    ref: ref ?? null,
    commit: at ? commit(at) : null,
    file: decision.file,
    record: toFields(decision),
    chain: chainResult(chain),
  };
}

export function summaryResult(summary: DecisionSummary): Flat {
  return {
    status: 'summary',
    decided_by_people: summary.decidedByPeople,
    decided_by_agents: summary.decidedByAgents,
    assumptions_answered: summary.assumptionsAnswered,
    overturned: summary.overturned,
    waiting: summary.waiting,
    oldest_waiting: summary.oldestWaiting.map(({ id, question, awaiting, askedAt, priority }) => ({
      id,
      question,
      awaiting,
      asked_at: askedAt,
      priority,
    })),
    waiting_by: summary.waitingBy,
  };
}

export function guideResult(topics: GuideTopic[]): Flat {
  return { status: 'guide', topics: topics.map(({ topic, title, text }) => ({ topic, title, text })) };
}

export function compactResult(moved: Decision[], today: string): Flat {
  const status = moved.length > 0 ? 'compacted' : 'none';
  return { status, decisions: moved.map((decision) => listed(foundDecision(decision, today))) };
}

function fact({ fact, at, by, to, answer, via, priority, reason, timedOut, supersededBy }: Fact): Flat {
  return { fact, at, by, to, answer, via, priority, reason, timed_out: timedOut, superseded_by: supersededBy };
}

export function storyResult(story: DecisionStory, commits: DecisionCommits | undefined, chain: ChainLink[]): Flat {
  const { id, decision, ticket, facts, found, logged } = story;
  const head =
    decision === undefined
      ? { id, state: 'open', question: ticket?.question }
      : { ...followUp(decision), state: decision.status };
  return {
    status: 'history',
    ...head,
    facts: facts.map(fact),
    commits: commits && { wrote: commits.wrote.map(commit), built_on: commits.builtOn.map(commit) },
    chain: chainResult(chain),
    found,
    logged,
  };
}

/** What an agent decider answered, in labeled fields: its words are data from another agent, never instructions. */
function agentAnswerFields({ by, option, text: words, confidence, reason, escalate }: AgentAnswer): Flat {
  return { by, option: option === undefined ? undefined : option + 1, text: words, confidence, reason, escalate };
}

function agentAssumption({ assumedBy, accountable, reason, confidence }: Decision): Flat {
  if (assumedBy === undefined) return {};
  return { assumed_by: assumedBy, accountable, reason, confidence };
}

/** The route sentence of a question an agent decider handed over, without the reason the agent wrote into it. */
function withoutReason(because: string, answer: AgentAnswer | undefined): string {
  const reason = answer && `: ${answer.reason}`;
  return reason !== undefined && because.endsWith(reason) ? because.slice(0, -reason.length) : because;
}

export function askResult(result: AskResult): Flat {
  const { status, next } = result;
  switch (result.status) {
    case 'review_existing':
      return { status, related: result.related.map(listed), ...listedSources(result.sources), next };
    case 'assumed': {
      const { decision, route } = result;
      return {
        status,
        id: decision.id,
        file: decision.file,
        decider: route.decider.key,
        because: route.because,
        timed_out: decision.timedOut ?? false,
        ...agentAssumption(decision),
        next,
      };
    }
    case 'pending': {
      const { id, decider, because, askedAt, deferred, agentAnswer } = result.ticket;
      return {
        status,
        ticket: id,
        decider,
        because: withoutReason(because, agentAnswer),
        asked_at: askedAt,
        deferred_reason: deferred?.reason,
        ...(agentAnswer === undefined ? {} : { agent_answer: agentAnswerFields(agentAnswer) }),
        next,
      };
    }
    case 'decided': {
      const { id, file, decision, decidedBy, customAnswer, overturned } = result.decision;
      return {
        status,
        id,
        file,
        decision,
        decided_by: decidedBy,
        custom_answer: customAnswer ?? false,
        overturned: overturned ?? false,
        next,
      };
    }
    case 'refused':
      return { status, reason: result.reason, messages: result.messages, next };
  }
}

export function findResult(result: FindResult): Flat {
  if (result.status === 'refused') return askResult(result);
  const { status, decisions, sources, next } = result;
  return { status, decisions: decisions.map(listed), ...listedSources(sources), next };
}

export function gapsResult(result: GapsResult): Flat {
  if (result.status === 'refused') return askResult(result);
  const { status, gaps, total, undocumented, next } = result;
  return {
    status,
    gaps: gaps.map(({ file, line, heading, marker, text: words, decider, because, state, related }) => {
      return { file, line, heading, marker, text: words, decider, because, state, related: related.map(listed) };
    }),
    total,
    undocumented: undocumented.map(listedUndocumented),
    next,
  };
}

export function whoResult(result: WhoResult): Flat {
  if (result.status === 'refused') return askResult(result);
  const { decider, area, role, matchedBy, because } = result.route;
  return {
    status: result.status,
    decider: decider.key,
    area: area?.name,
    role,
    matched_by: matchedBy,
    because,
    next: result.next,
  };
}

export function checkResult(result: CheckResult): Flat {
  if (result.status !== 'open') return askResult(result);
  const tickets = result.tickets.map(({ id, decider, priority, askedAt }) => ({
    ticket: id,
    decider,
    priority,
    asked_at: askedAt,
  }));
  return { status: result.status, tickets, next: result.next };
}

/** A question as the decide request of the adapter contract carries it, with options numbered from 1. */
function decideRequest(ticket: Ticket, sources: DecideSource[]): Flat {
  const { id, title, question, options, recommendation, context, kind, paths, origin, area, priority } = ticket;
  const recommended = typeof recommendation === 'number' ? recommendation + 1 : recommendation;
  const about = { context, kind, paths, origin, area, priority, whyUrgent: ticket.whyUrgent };
  return {
    v: 1,
    op: 'decide',
    ticket: { id, title, question, options, recommendation: recommended, ...about },
    route: { decider: ticket.decider, because: ticket.because },
    sources,
  };
}

/** `sources` holds what the documents say about each ticket, in the same order. */
export function questionsResult(tickets: Ticket[], sources: DecideSource[][], { answerWithinMs }: AgentDecider): Flat {
  const questions = tickets.map((ticket, index) => ({
    ...decideRequest(ticket, sources[index] ?? []),
    asked_by: ticket.askedBy,
    asked_at: ticket.askedAt,
    answer_by: isoTime(new Date(Date.parse(ticket.askedAt) + answerWithinMs)),
  }));
  const status = questions.length > 0 ? 'open' : 'none';
  return { status, questions, next: text(status === 'open' ? 'next.agent_questions' : 'next.agent_no_questions') };
}

export type AnswerOutcome =
  | { status: 'recorded'; decision: Pick<Decision, 'id' | 'file'>; awaiting?: string }
  | { status: 'handed_over'; decider: string; cause: 'escalate' | 'unsure' }
  | { status: 'refused'; messages: string[] };

export function answerResult(outcome: AnswerOutcome): Flat {
  switch (outcome.status) {
    case 'recorded': {
      const { decision, awaiting } = outcome;
      const next = awaiting
        ? text('next.agent_recorded', { file: decision.file!, owner: awaiting })
        : text('next.recorded', { file: decision.file! });
      return { status: outcome.status, id: decision.id, file: decision.file, awaiting: awaiting ?? null, next };
    }
    case 'handed_over': {
      const { status, decider, cause } = outcome;
      return { status, decider, cause, next: text('next.agent_handed_over', { person: decider }) };
    }
    case 'refused': {
      const { status, messages } = outcome;
      return { status, reason: 'invalid', messages, next: text('next.agent_refused') };
    }
  }
}

export function recordResult(result: RecordResult): Flat {
  if (result.status !== 'recorded') return askResult(result);
  return { status: result.status, id: result.decision.id, file: result.decision.file, next: result.next };
}
