import type { Config, Decision, Priority, Ticket } from '../types.js';

interface PersonView {
  key: string;
  name?: string;
  roles: string[];
}

interface AgentAnswerView {
  by: string;
  option?: number;
  text?: string;
  confidence: number;
  reason: string;
  escalate?: boolean;
}

/** A question that waits for a person. `option` and `recommendation` indexes are zero-based. */
interface QuestionView {
  id: string;
  title?: string;
  question: string;
  options?: string[];
  recommendation?: number | string;
  context?: string;
  kind?: string;
  paths?: string[];
  area?: string;
  priority: Priority;
  whyUrgent?: string;
  decider: string;
  because: string;
  askedBy?: string;
  askedAt: string;
  deferred?: { by: string; reason: string; at: string };
  agentAnswer?: AgentAnswerView;
  /** True when the person viewing may answer it now. */
  mine: boolean;
}

interface DecisionView {
  id: string;
  status: Decision['status'];
  title?: string;
  question: string;
  decision: string;
  options?: string[];
  chosen?: number;
  assumed?: number;
  overturned?: boolean;
  followUp?: 'open' | 'done';
  awaiting?: string;
  note?: string;
  kind?: string;
  areas?: string[];
  paths?: string[];
  priority?: Priority;
  decidedBy: string;
  via: Decision['via'];
  accountable?: string;
  assumedBy?: string;
  reason?: string;
  confidence?: number;
  askedBy?: string;
  decidedAt: string;
  supersededBy?: string;
  file?: string;
}

export interface Overview {
  repo: string;
  /** The person the page acts as. Absent when it only shows. */
  me?: string;
  readOnly: boolean;
  generatedAt: string;
  people: PersonView[];
  /** Open questions, the viewer's first, then by priority and age. */
  questions: QuestionView[];
  /** Answers of agent deciders that still wait for their owner to confirm or overturn them. */
  agentAnswers: DecisionView[];
  /** Every decision, newest first. */
  decisions: DecisionView[];
}

interface OverviewSources {
  repo: string;
  config: Config;
  tickets: Ticket[];
  decisions: Decision[];
  me?: string;
  readOnly: boolean;
  now: Date;
}

const URGENCY: Record<Priority, number> = { urgent: 0, blocking: 1, 'can-wait': 2, fyi: 3 };

function questionView(ticket: Ticket, me: string | undefined): QuestionView {
  const { id, title, question, options, recommendation, context, kind, paths, area, priority, whyUrgent } = ticket;
  const { decider, because, askedBy, askedAt, deferred, agentAnswer } = ticket;
  return {
    id,
    title,
    question,
    options,
    recommendation,
    context,
    kind,
    paths,
    area,
    priority,
    whyUrgent,
    decider,
    because,
    askedBy,
    askedAt,
    deferred,
    agentAnswer: agentAnswer && {
      by: agentAnswer.by,
      option: agentAnswer.option,
      text: agentAnswer.text,
      confidence: agentAnswer.confidence,
      reason: agentAnswer.reason,
      escalate: agentAnswer.escalate,
    },
    mine: decider === me,
  };
}

function decisionView(decision: Decision): DecisionView {
  const { id, status, title, question, options, chosen, assumed, overturned, followUp, awaiting, note } = decision;
  const { kind, areas, paths, priority, decidedBy, via, accountable, assumedBy, reason, confidence } = decision;
  const { askedBy, decidedAt, supersededBy, file } = decision;
  return {
    id,
    status,
    title,
    question,
    decision: decision.decision,
    options,
    chosen,
    assumed,
    overturned,
    followUp,
    awaiting,
    note,
    kind,
    areas,
    paths,
    priority,
    decidedBy,
    via,
    accountable,
    assumedBy,
    reason,
    confidence,
    askedBy,
    decidedAt,
    supersededBy,
    file,
  };
}

/** An answer an agent decider gave as an assumption, which its owner has not confirmed or overturned yet. */
export function waitsForOwner({ assumedBy, decidedBy, status, awaiting }: Decision): boolean {
  return assumedBy !== undefined && decidedBy === assumedBy && status === 'assumed' && awaiting !== undefined;
}

export function buildOverview(sources: OverviewSources): Overview {
  const { repo, config, tickets, decisions, me, readOnly, now } = sources;
  const agentAnswers = decisions.filter(waitsForOwner).sort((a, b) => b.decidedAt.localeCompare(a.decidedAt));
  const reviewed = new Set(agentAnswers.map(({ id }) => id));
  const questions = tickets
    .filter(({ id }) => !reviewed.has(id))
    .map((ticket) => questionView(ticket, me))
    .sort(
      (a, b) =>
        Number(b.mine) - Number(a.mine) ||
        URGENCY[a.priority] - URGENCY[b.priority] ||
        a.askedAt.localeCompare(b.askedAt),
    );
  return {
    repo,
    me,
    readOnly,
    generatedAt: now.toISOString(),
    people: Object.values(config.people).map(({ key, name, roles }) => ({ key, name, roles })),
    questions,
    agentAnswers: agentAnswers.map(decisionView),
    decisions: [...decisions].sort((a, b) => b.decidedAt.localeCompare(a.decidedAt)).map(decisionView),
  };
}
