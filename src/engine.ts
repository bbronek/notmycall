import { DEPTH_VARIABLE, runAdapter } from './adapters.js';
import { checkAgentAnswer } from './agents/answer.js';
import { AGENT_TRANSPORT, AgentInbox } from './agents/inbox.js';
import { loadConfig, repoRoot } from './config.js';
import { undocumented } from './completion.js';
import { consult, sourceDocuments, sourcesForAgent } from './consult.js';
import { DecisionLog } from './decisions.js';
import { DEFAULTS } from './defaults.js';
import { BIN, CONFIG_FILE } from './names.js';
import { type OpenGap, openGaps } from './gaps.js';
import { completes } from './history.js';
import { checkOrigin } from './origin.js';
import { ID_PATTERN } from './record.js';
import { resolveRoute } from './routing.js';
import { findRelated, foundDecision, foundTicket } from './search.js';
import { findSecret } from './secrets.js';
import { appendEvent, type HandOverCause, type LogEvent, readEvents, stateDir, syncDue, TicketStore } from './state.js';
import { text, type TextKey } from './texts.js';
import { LocalTransport, removeLocalAnswer, writeLocalAnswer } from './transports/local.js';
import { connectSlack, type SlackConnector, SlackTransport } from './transports/slack.js';
import { isTrusted } from './trust.js';
import {
  type AgentAnswer,
  type AgentDecider,
  type Answer,
  type AskRequest,
  type AskResult,
  type Config,
  type Decision,
  type DecideRequest,
  type DecisionVia,
  type FoundSource,
  NotMyCallError,
  type Priority,
  type Related,
  type Route,
  type RouteQuery,
  type Ticket,
  type Transport,
  type TransportContext,
} from './types.js';
import { choosingOption, fold, isoTime, optionNamed, posixPath } from './values.js';

export interface EngineOptions {
  /** Any directory inside the repo. */
  cwd: string;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** Opens the Slack client once a question goes to Slack. Without it, Slack is reached as if no token were set. */
  slack?: SlackConnector;
  /**
   * The environment an agent decider's command runs in, and where NOTMYCALL_DEPTH is read. Defaults to this process's.
   */
  env?: Record<string, string | undefined>;
}

/** A decision a person stated in chat, as the agent that heard it writes it down. */
export interface RecordRequest {
  question: string;
  decision: string;
  /** Person key of who decided. Required when more than one person is listed. */
  saidBy?: string;
  title?: string;
  kind?: string;
  paths?: string[];
  /** The place in a spec or an ADR that the decision completes, as in AskRequest. */
  origin?: string;
  context?: string;
  /** Set after reviewing the candidates the ask-once guard returned. */
  confirmNew?: boolean;
  askedBy?: string;
}

export interface FindRequest {
  topic: string;
  kind?: string;
  paths?: string[];
  limit?: number;
  /** The ids to search among, superseded decisions included. Without it, every decision that still holds. */
  among?: ReadonlySet<string>;
  askedBy?: string;
}

export interface CheckRequest {
  /** Without a ticket, every open question is listed. */
  ticket?: string;
  waitSeconds?: number;
  /** Closes the follow-up of the decision the ticket names. */
  resolve?: boolean;
}

export interface DeferRequest {
  /** Person key of the decider who cannot decide yet. */
  by: string;
  reason: string;
}

type Refused = Extract<AskResult, { status: 'refused' }>;
type ReviewExisting = Extract<AskResult, { status: 'review_existing' }>;
type Outcome = Extract<AskResult, { status: 'assumed' | 'pending' | 'decided' }>;

/** Every result an agent gets also lists the decisions whose follow-up is still open, until one is closed. */
export type WithFollowUps<T> = T & { openFollowUps: Decision[] };

export type FindResult =
  /** `sources` is absent when NOTMYCALL.yml names no specs or ADRs, or when only decisions were asked for. */
  { status: 'found' | 'none'; decisions: Related[]; sources?: FoundSource[]; next: string } | Refused;

export interface GapsRequest {
  /** Documents or folders. Without any, every document that NOTMYCALL.yml names. */
  paths?: string[];
  limit?: number;
}

/** `undocumented` holds the answers that the spec or ADR they complete does not say yet. */
export type GapsResult =
  | { status: 'found' | 'none'; gaps: OpenGap[]; total: number; undocumented: Decision[]; next: string }
  | Refused;

export type WhoResult =
  | {
      status: 'route';
      route: Route;
      next: string;
    }
  | Refused;

export type CheckResult = { status: 'open'; tickets: Ticket[]; next: string } | Outcome | Refused;

export type RecordResult = { status: 'recorded'; decision: Decision; next: string } | ReviewExisting | Refused;

/** What one sync changed. */
export interface SyncResult {
  recorded: Decision[];
}

export interface WatchOptions {
  signal?: AbortSignal;
  /** Syncs only while a blocking or urgent question is open, the only kind that falls back. */
  onlyWhileWaiting?: boolean;
  onSync?: (result: SyncResult) => void;
  /** Hears why a tick was skipped, such as an invalid NOTMYCALL.yml. */
  onError?: (error: unknown) => void;
}

interface Session {
  config: Config;
  state: string;
  log: DecisionLog;
  tickets: TicketStore;
  agents: AgentInbox;
  askingTransport: Transport;
  transports: ReadonlyMap<string, Transport>;
  context: TransportContext;
}

type Asked = Omit<Decision, 'status' | 'decision' | 'decidedBy' | 'via' | 'decidedAt'>;

type Choice = Pick<Decision, 'chosen' | 'decision'>;

type Existing = Pick<ReviewExisting, 'related' | 'sources'>;

type Settled = { decision: Decision; recorded?: boolean };

type Progress = (Settled & { route: Route }) | { ticket: Ticket; route: Route };

type Field = [name: string, value: string | undefined];

type Placement = Pick<Ticket, 'area' | 'decider' | 'because' | 'transport'>;

type Routed = RouteQuery & Pick<Ticket, 'supersedes'>;

const VIA: Record<Answer['via'], DecisionVia> = { cli: 'inbox', reaction: 'slack-reaction', reply: 'slack-reply' };

const stopsWork = (priority: Priority) => priority === 'blocking' || priority === 'urgent';
const posixPaths = (paths?: string[]) => paths?.map(posixPath);
const limits = DEFAULTS.ask;

function tooLong(field: string, value: string | undefined, max: number): string[] {
  return value !== undefined && value.length > max ? [text('ask.too_long', { field, length: value.length, max })] : [];
}

function titleProblems(title: string | undefined): string[] {
  const words = title?.split(/\s+/).filter(Boolean).length;
  const { titleMinWords: min, titleMaxWords: max } = limits;
  return words !== undefined && (words < min || words > max) ? [text('ask.title_words', { min, max })] : [];
}

function problems(request: AskRequest, priority: Priority): string[] {
  const { question, title, options, recommendation, context } = request;
  const found: string[] = [];
  if (question.trim() === '') found.push(text('ask.question_missing'));
  found.push(...tooLong('question', question, limits.questionMaxLength), ...titleProblems(title));
  if (options !== undefined && (options.length < limits.optionsMin || options.length > limits.optionsMax)) {
    found.push(text('ask.options_count', { min: limits.optionsMin, max: limits.optionsMax }));
  }
  if (typeof recommendation === 'string' && recommendation.trim() === '') found.push(text('ask.recommendation_empty'));
  if (typeof recommendation === 'number' && options?.[recommendation] === undefined) {
    found.push(text('ask.recommendation_option', { option: recommendation + 1 }));
  }
  found.push(...tooLong('context', context, limits.contextMaxLength));
  if (priority === 'fyi' && recommendation === undefined) found.push(text('ask.fyi_recommendation'));
  if (priority === 'urgent' && !request.whyUrgent?.trim()) found.push(text('ask.why_urgent_missing'));
  return found;
}

function recordProblems(request: RecordRequest, people: string[]): string[] {
  const { question, decision, saidBy, title, context } = request;
  const listed = people.join(', ');
  const found: string[] = [];
  if (question.trim() === '') found.push(text('record.question_missing'));
  found.push(...tooLong('question', question, limits.questionMaxLength));
  if (decision.trim() === '') found.push(text('record.decision_missing'));
  if (saidBy === undefined && people.length > 1) found.push(text('record.said_by_missing', { people: listed }));
  if (saidBy !== undefined && !people.includes(saidBy)) {
    found.push(text('record.said_by_unknown', { person: saidBy, people: listed }));
  }
  found.push(...titleProblems(title), ...tooLong('context', context, limits.contextMaxLength));
  return found;
}

function secrets(fields: Field[]): Refused | undefined {
  const found = fields.flatMap(([field, value]) => {
    const match = value === undefined ? undefined : findSecret(value);
    return match === undefined ? [] : [{ field, character: match.index + 1 }];
  });
  if (found.length === 0) return undefined;
  const messages = found.map((at) => text('ask.secret', at));
  return { status: 'refused', reason: 'secret', messages, next: text('next.refused_secret') };
}

const pathFields = (paths: string[] = []) => paths.map((path, index): Field => [`path ${index + 1}`, path]);

function askFields(request: AskRequest): Field[] {
  const { question, title, options = [], recommendation, context, whyUrgent, paths, origin } = request;
  return [
    ['question', question],
    ['title', title],
    ...options.map((option, index): Field => [`option ${index + 1}`, option]),
    ['recommendation', typeof recommendation === 'string' ? recommendation : undefined],
    ['context', context],
    ['why_urgent', whyUrgent],
    ['origin', origin],
    ...pathFields(paths),
  ];
}

function recordFields({ question, decision, title, context, paths, origin }: RecordRequest): Field[] {
  return [
    ['question', question],
    ['decision', decision],
    ['title', title],
    ['context', context],
    ['origin', origin],
    ...pathFields(paths),
  ];
}

function originOf(root: string, given: string | undefined): { origin?: string; problems: string[] } {
  if (given === undefined) return { problems: [] };
  const checked = checkOrigin(root, given);
  return 'problem' in checked ? { problems: [checked.problem] } : { origin: checked.origin, problems: [] };
}

function reopenProblems(log: DecisionLog, id: string | undefined): string[] {
  if (id === undefined) return [];
  const reopened = ID_PATTERN.test(id) ? log.get(id) : undefined;
  if (reopened === undefined) return [text('ask.supersedes_missing', { id })];
  if (reopened.status === 'superseded') return [text('ask.supersedes_superseded', { id })];
  return reopened.awaiting === undefined ? [] : [text('ask.supersedes_awaiting', { id, person: reopened.awaiting })];
}

function recommended(options: string[] = [], recommendation: number | string): { index?: number; text: string } {
  const index = typeof recommendation === 'number' ? recommendation : optionNamed(options, recommendation);
  const option = index === undefined ? undefined : options[index];
  return option === undefined ? { text: String(recommendation) } : { index, text: option };
}

function asked(ticket: Ticket): Asked {
  const { id, title, question, options, context, kind, area, paths, origin, priority } = ticket;
  const { askedBy, askedAt, supersedes } = ticket;
  const areas = area === undefined ? undefined : [area];
  return { id, title, question, options, context, kind, areas, paths, origin, priority, askedBy, askedAt, supersedes };
}

function assumeRecommendation(
  ticket: Ticket,
  recommendation: { index?: number; text: string },
  awaiting: string | undefined,
): Decision {
  return {
    ...asked(ticket),
    status: 'assumed',
    decision: recommendation.text,
    assumed: recommendation.index,
    awaiting,
    decidedBy: 'agent',
    via: 'agent',
    decidedAt: ticket.askedAt,
  };
}

function noted(ticket: Ticket | undefined): Decision | undefined {
  if (ticket?.priority !== 'fyi' || ticket.recommendation === undefined) return undefined;
  return assumeRecommendation(ticket, recommended(ticket.options, ticket.recommendation), undefined);
}

function chosen(question: Asked, answer: Answer): string {
  if (answer.option === undefined) {
    if (!answer.text?.trim()) throw new NotMyCallError(text('error.answer_empty', { id: question.id }));
    return answer.text;
  }
  const option = question.options?.[answer.option];
  if (option === undefined) {
    throw new NotMyCallError(text('error.answer_option', { id: question.id, option: answer.option + 1 }));
  }
  return option;
}

function canTakeBack({ via }: Answer): boolean {
  return via !== 'cli';
}

function sameAnswer(a: Answer, b: Answer): boolean {
  return a.option === b.option && a.text === b.text && a.by === b.by;
}

function differs(before: Choice, after: Choice): boolean {
  if (before.chosen !== undefined || after.chosen !== undefined) return after.chosen !== before.chosen;
  return fold(after.decision) !== fold(before.decision);
}

function unconfirmedAgentChoice(previous: Decision | undefined): Choice | undefined {
  if (previous?.assumedBy === undefined || previous.decidedBy !== previous.assumedBy) return undefined;
  return { chosen: previous.status === 'assumed' ? previous.assumed : previous.chosen, decision: previous.decision };
}

function agentFacts(previous: Decision | undefined): Partial<Decision> {
  if (previous?.assumedBy === undefined) return {};
  const { assumedBy, accountable, reason, confidence, model } = previous;
  return { assumedBy, accountable, reason, confidence, model };
}

function overturns(previous: Decision | undefined, choice: Choice): Pick<Decision, 'overturned' | 'followUp'> {
  const agent = unconfirmedAgentChoice(previous);
  if (agent) {
    const overturned = differs(agent, choice);
    return { overturned, followUp: overturned ? 'open' : previous?.followUp };
  }
  if (previous?.status === 'decided') {
    const changed = differs(previous, choice);
    const inWords = previous.overturned === false ? changed : previous.overturned;
    const overturned = previous.assumed === undefined ? inWords : choice.chosen !== previous.assumed;
    return { overturned, followUp: changed ? 'open' : previous.followUp };
  }
  const assumption = previous?.status === 'assumed' ? previous : undefined;
  const overturned = assumption && differs({ chosen: assumption.assumed, decision: assumption.decision }, choice);
  return { overturned, followUp: overturned ? 'open' : undefined };
}

function decide(question: Asked, previous: Decision | undefined, given: Answer): Decision {
  const answer = choosingOption(question.options, given);
  const decision = chosen(question, answer);
  const custom = answer.option === undefined;
  return {
    ...question,
    ...agentFacts(previous),
    status: 'decided',
    decision,
    note: custom ? undefined : answer.text,
    chosen: answer.option,
    customAnswer: custom ? true : undefined,
    assumed: unconfirmedAgentChoice(previous)?.chosen ?? previous?.assumed,
    timedOut: previous?.timedOut,
    reviewAfter: previous?.reviewAfter,
    awaiting: undefined,
    documented: undefined,
    ...overturns(previous, { chosen: answer.option, decision }),
    decidedBy: answer.by,
    via: VIA[answer.via],
    evidence: answer.evidence,
    decidedAt: answer.at,
  };
}

function whilePending({ priority, deferred }: Ticket): TextKey {
  if (deferred) return 'next.pending_deferred';
  return priority === 'can-wait' ? 'next.pending_can_wait' : 'next.pending_blocking';
}

function assumedNext({ assumedBy: agent, awaiting, accountable }: Decision): string {
  const owner = awaiting ?? accountable;
  if (agent === undefined || owner === undefined) return text('next.assumed');
  return text('next.agent_answered', { agent, owner });
}

function outcome(state: Progress): Outcome {
  if ('ticket' in state) {
    const { ticket, route } = state;
    return { status: 'pending', ticket, route, next: text(whilePending(ticket)) };
  }
  const { decision, route } = state;
  if (decision.status === 'assumed') return { status: 'assumed', decision, route, next: assumedNext(decision) };
  return { status: 'decided', decision, next: text('next.decided', { file: decision.file! }) };
}

function completing(root: string, state: Progress): Outcome {
  const result = outcome(state);
  if (result.status !== 'decided' || undocumented(root, [result.decision]).length === 0) return result;
  const { file, origin } = result.decision;
  return { ...result, next: text('next.decided_undocumented', { file: file!, origin: origin! }) };
}

function agentInboxTransport(inbox: AgentInbox): Transport {
  return {
    name: AGENT_TRANSPORT,
    post: async () => undefined,
    poll: async () => null,
    confirm: (ticket) => inbox.remove(ticket.id),
  };
}

type CommandDecider = AgentDecider & { run: string[] };

function runsCommand(agent: AgentDecider | undefined): agent is CommandDecider {
  return agent?.run !== undefined;
}

function decideRequest(ticket: Ticket, sources: DecideRequest['sources']): DecideRequest {
  const { decider, because } = ticket;
  return { v: 1, op: 'decide', ticket: onTheWire(ticket), route: { decider, because }, sources };
}

function forAgent({ transport }: Pick<Ticket, 'transport'>): boolean {
  return transport === AGENT_TRANSPORT;
}

function becauseForPerson(route: Route, { agentAnswer }: Ticket, answered: boolean): string {
  const agent = agentAnswer?.by ?? route.agent?.key;
  if (agent === undefined) return route.because;
  const words = { because: route.because, agent, person: route.decider.key };
  if (agentAnswer === undefined) return text('because.agent_without', words);
  const { confidence, reason } = agentAnswer;
  return text(answered ? 'because.agent_answered' : 'because.agent_handed', { ...words, confidence, reason });
}

function personRoute(route: Route, ticket: Ticket): Route {
  if (route.agent === undefined || forAgent(ticket)) return route;
  return { ...route, agent: undefined, because: ticket.because };
}

function agentsWaitedOnBy(open: Ticket[], asker: string): string[] {
  const heldByAgents = open.filter(forAgent);
  const reached = [asker];
  for (const waiting of reached) {
    for (const { askedBy, decider } of heldByAgents) {
      if (askedBy === waiting && !reached.includes(decider)) reached.push(decider);
    }
  }
  return reached.slice(1);
}

function loop(message: string): Refused {
  return { status: 'refused', reason: 'loop', messages: [message], next: text('next.refused_loop') };
}

function untrusted(entry: string): Refused {
  const messages = [text('ask.untrusted', { entry, file: CONFIG_FILE })];
  return { status: 'refused', reason: 'untrusted', messages, next: text('next.refused_untrusted', { bin: BIN, file: CONFIG_FILE }) };
}

/** Options are 1-based outside the code, so the recommended option is too. */
function onTheWire(ticket: Ticket): Ticket {
  const { recommendation } = ticket;
  return { ...ticket, recommendation: typeof recommendation === 'number' ? recommendation + 1 : recommendation };
}

function asDecideResponse(answer: AgentAnswer): Record<string, unknown> {
  const { option, text: words, confidence, reason, escalate, model } = answer;
  return { option: option === undefined ? undefined : option + 1, text: words, confidence, reason, escalate, model };
}

function agentChoice(ticket: Ticket, { option, text: words }: AgentAnswer): Choice {
  const decision = option === undefined ? words : ticket.options?.[option];
  return { chosen: option, decision: decision ?? '' };
}

function agentAssumption(
  ticket: Ticket,
  previous: Decision | undefined,
  { agent, answer, awaiting }: { agent: AgentDecider; answer: AgentAnswer; awaiting: string },
): Decision {
  const choice = agentChoice(ticket, answer);
  const asker = previous?.status === 'assumed' ? previous : undefined;
  const changed = asker !== undefined && differs({ chosen: asker.assumed, decision: asker.decision }, choice);
  return {
    ...asked(ticket),
    status: 'assumed',
    decision: choice.decision,
    assumed: choice.chosen,
    overturned: changed || undefined,
    followUp: changed ? 'open' : undefined,
    awaiting,
    decidedBy: agent.key,
    via: 'agent-decider',
    accountable: agent.owner,
    assumedBy: agent.key,
    reason: answer.reason,
    confidence: answer.confidence,
    model: answer.model,
    decidedAt: answer.at,
    reviewAfter: previous?.reviewAfter,
  };
}

function untilDown(transport: Transport): Transport {
  const failed = new Map<string, unknown>();
  let inARow = 0;
  let last: unknown;
  async function call<T>({ id }: Ticket, method: () => Promise<T>): Promise<T> {
    if (failed.has(id)) throw failed.get(id);
    if (inARow >= 2) throw last;
    try {
      const result = await method();
      inARow = 0;
      return result;
    } catch (error) {
      failed.set(id, error);
      inARow += 1;
      last = error;
      throw error;
    }
  }
  return {
    name: transport.name,
    post: (ticket, context) => call(ticket, () => transport.post(ticket, context)),
    poll: (ticket, context) => call(ticket, () => transport.poll(ticket, context)),
    confirm: (ticket, decision, context) =>
      call(ticket, async () => transport.confirm?.(ticket, decision, context)).catch(() => undefined),
  };
}

function stoppingWhenDown(session: Session): Session {
  const transports = new Map([...session.transports].map(([name, transport]) => [name, untilDown(transport)]));
  return { ...session, askingTransport: transports.get(session.askingTransport.name)!, transports };
}

function transportOf({ askingTransport, transports }: Session, ticket: Pick<Ticket, 'transport'>): Transport {
  return transports.get(ticket.transport) ?? askingTransport;
}

function cause(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error)).trim();
  return /[.!?]$/.test(message) ? message : `${message}.`;
}

function newest(log: DecisionLog, decision: Decision): Decision {
  const seen = new Set([decision.id]);
  for (let current = decision; ; ) {
    const id = current.supersededBy;
    const newer = id !== undefined && ID_PATTERN.test(id) && !seen.has(id) ? log.get(id) : undefined;
    if (newer === undefined) return current;
    seen.add(newer.id);
    current = newer;
  }
}

/**
 * The workflow of notmycall. Every call reads NOTMYCALL.yml and the state directory again, so nothing is kept between
 * calls, and the time comes only from the injected clock.
 */
export class Engine {
  private readonly options: EngineOptions;
  private readonly slack: SlackTransport;

  constructor(options: EngineOptions) {
    this.options = options;
    this.slack = new SlackTransport(options.slack ?? (() => connectSlack(undefined)));
  }

  /**
   * Returns the related decisions and open questions instead of asking, unless the request confirms that the question
   * is new. Otherwise records an assumption, or opens a ticket and waits inside the call as long as its priority says.
   * A question that reopens a decision supersedes it only once a person answers. Option indexes are zero-based, as
   * everywhere in memory.
   */
  async ask(request: AskRequest): Promise<WithFollowUps<AskResult>> {
    return this.agentCall(
      (session, started) => this.askWith(session, request, started),
      secrets(askFields(request)),
    );
  }

  private async askWith(session: Session, request: AskRequest, started: number): Promise<AskResult> {
    const { config, log, tickets, askingTransport } = session;
    const priority = request.priority ?? DEFAULTS.ask.priority;
    const askedBy = request.askedBy ?? DEFAULTS.askedBy;
    // Set by runAdapter: a command that answers as an agent decider cannot ask in turn.
    const depth = (this.options.env ?? process.env)[DEPTH_VARIABLE];
    if (depth) {
      await this.event(session, 'loop_refused', { priority, askedBy });
      return loop(text('ask.loop_depth', { depth }));
    }
    const given = originOf(session.context.cwd, request.origin);
    const messages = [...problems(request, priority), ...given.problems, ...reopenProblems(log, request.supersedes)];
    if (messages.length > 0) {
      return { status: 'refused', reason: 'invalid', messages, next: text('next.refused_invalid') };
    }
    if (priority === 'urgent' && !config.limits.allowUrgent) {
      const reason = 'urgent-disabled';
      return { status: 'refused', reason, messages: [text('ask.urgent_disabled')], next: text('next.refused_urgent') };
    }
    const now = this.options.now();
    const paths = posixPaths(request.paths);
    const reopened = request.supersedes === undefined ? undefined : log.get(request.supersedes);
    const origin = given.origin ?? reopened?.origin;
    const routed = this.route(session, { kind: request.kind, paths, priority, askedBy, supersedes: request.supersedes });
    const route = await this.withinCaps(session, routed, now);
    const agent = route.agent?.key;
    if (agent !== undefined && agentsWaitedOnBy(await tickets.list(), agent).includes(askedBy)) {
      await this.event(session, 'loop_refused', { priority, askedBy, decider: agent });
      return loop(text('ask.loop_cycle', { agent, asker: askedBy }));
    }
    const reached = runsCommand(route.agent) ? route.agent : undefined;
    if (reached && !(await isTrusted(config, session.context.cwd, reached.key))) return untrusted(`agents.${reached.key}.run`);
    const existing = await this.guard(session, { ...request, paths, origin }, route, { priority, askedBy });
    if (existing) {
      const next = existing.sources?.length ? 'next.review_existing_sources' : 'next.review_existing';
      return { status: 'review_existing', ...existing, next: text(next) };
    }
    const decider = agent ?? route.decider.key;
    const capped = priority === 'can-wait' ? await this.overCap(session, decider) : undefined;
    if (capped) return capped;
    const recommendation =
      request.recommendation === undefined ? undefined : recommended(request.options, request.recommendation);
    const question: Omit<Ticket, 'id'> = {
      title: request.title,
      question: request.question,
      options: request.options,
      recommendation: recommendation?.index ?? recommendation?.text,
      context: request.context,
      kind: request.kind,
      paths,
      origin,
      area: route.area?.name,
      priority,
      whyUrgent: request.whyUrgent,
      decider,
      because: route.because,
      askedBy,
      askedAt: isoTime(now),
      supersedes: request.supersedes,
      transport: route.agent ? AGENT_TRANSPORT : askingTransport.name,
      ref: {},
    };
    const awaiting = priority === 'can-wait' ? route.decider.key : undefined;
    const filed = priority === 'can-wait' || (priority === 'fyi' && config.priorities.fyi.file !== false);
    const assume =
      recommendation !== undefined && filed
        ? (id: string) => assumeRecommendation({ ...question, id }, recommendation, awaiting)
        : undefined;
    const { id, assumption: recorded } = await this.reserveId(session, question, now, assume);
    const ticket: Ticket = { ...question, id };
    const assumption = recorded ?? noted(ticket);
    const delivery = await this.deliver(session, ticket);
    const waits = stopsWork(priority);
    if ('failure' in delivery && waits) {
      await tickets.remove(id);
      const messages = [cause(delivery.failure)];
      return { status: 'refused', reason: 'transport', messages, next: text('next.refused_transport') };
    }
    await this.event(session, 'ask', ticket);
    if (forAgent(ticket)) await this.event(session, 'agent_asked', ticket);
    if (routed.agent && !route.agent) await this.handedOver(session, { ...ticket, decider: routed.agent.key }, 'cap');
    if (recorded) await this.event(session, 'assumed', ticket);
    if ('failure' in delivery) {
      const undelivered: Ticket = { ...ticket, ref: undefined };
      await tickets.save(undelivered);
      const why = text('next.undelivered', { cause: cause(delivery.failure) });
      if (assumption) return { status: 'assumed', decision: assumption, route, next: `${text('next.assumed')} ${why}` };
      return { status: 'pending', ticket: undelivered, route, next: `${text(whilePending(undelivered))} ${why}` };
    }
    const { delivered } = delivery;
    await this.event(session, 'delivered', ticket);
    if (reached) await this.reachAgent(session, delivered, route, reached);
    if (assumption && !reached) {
      return { status: 'assumed', decision: assumption, route, next: text('next.assumed') };
    }
    const until = started + config.priorities[priority].waitMs;
    const current = reached ? ((await tickets.get(id)) ?? delivered) : delivered;
    const state = waits || reached ? await this.wait(session, current, until) : undefined;
    if (state && 'decision' in state) log.adopt(id);
    return completing(session.context.cwd, state ?? { ticket: current, route: personRoute(route, current) });
  }

  private async withinCaps({ state, tickets }: Session, route: Route, now: Date): Promise<Route> {
    const { agent } = route;
    if (agent === undefined) return route;
    const words = { because: route.because, agent: agent.key, person: route.decider.key };
    const held = (await tickets.list()).filter((ticket) => forAgent(ticket) && ticket.decider === agent.key);
    if (held.length >= agent.maxOpen) {
      return { ...route, agent: undefined, because: text('because.agent_open', { ...words, n: held.length }) };
    }
    const since = now.getTime() - DEFAULTS.agentCaps.perDayWindowMs;
    const taken = (await readEvents(state)).filter(
      ({ event, decider, at }) => event === 'ask' && decider === agent.key && Date.parse(at) > since,
    );
    if (taken.length < agent.maxPerDay) return route;
    return { ...route, agent: undefined, because: text('because.agent_day', { ...words, n: taken.length }) };
  }

  private async overCap({ config, tickets }: Session, decider: string): Promise<Refused | undefined> {
    const open = await tickets.list();
    const n = open.filter((ticket) => ticket.priority === 'can-wait' && ticket.decider === decider).length;
    if (n < config.limits.openPerDecider) return undefined;
    const messages = [text('ask.open_limit', { decider, n })];
    return { status: 'refused', reason: 'limit', messages, next: text('next.refused_limit') };
  }

  /**
   * The Ticket contract has no delivery state, so `ref` carries it. A ticket is reserved with an empty one, so that a
   * sync elsewhere does not post it a second time, and only a failed delivery removes it, for the next sync to retry.
   */
  private async deliver(session: Session, ticket: Ticket): Promise<{ delivered: Ticket } | { failure: unknown }> {
    let ref: Record<string, string> | undefined;
    try {
      ref = await transportOf(session, ticket).post(ticket, session.context);
    } catch (failure) {
      return { failure };
    }
    const delivered: Ticket = { ...ticket, ref: ref ?? {} };
    if (ticket.priority === 'fyi' && session.log.get(ticket.id)) await session.tickets.remove(ticket.id);
    else await this.updateLatest(session, ticket.id, (current) => ({ ...current, ref: delivered.ref }));
    return { delivered };
  }

  private async updateLatest(
    session: Session,
    id: string,
    change: (current: Ticket) => Ticket,
  ): Promise<Ticket | undefined> {
    const current = await session.tickets.get(id);
    if (current === undefined) return undefined;
    const changed = change(current);
    return (await this.saveWhileOpen(session, changed)) ? changed : undefined;
  }

  /** Searches the recorded decisions and the open questions by topic, kind and paths, and asks nobody. */
  async find(request: FindRequest): Promise<WithFollowUps<FindResult>> {
    return this.agentCall<FindResult>(async (session) => {
      const query = { question: request.topic, kind: request.kind, paths: posixPaths(request.paths) };
      const route = this.route(session, query);
      const limit = request.limit ?? DEFAULTS.find.limit;
      const { minSharedTokens } = DEFAULTS.find;
      const decisions = await this.search(session, query, route, { limit, minSharedTokens, among: request.among });
      await this.event(session, 'find', { id: decisions[0]?.id, askedBy: request.askedBy ?? DEFAULTS.askedBy });
      const documents = request.among ? undefined : sourceDocuments(session.context.cwd, session.config);
      const topic = { text: request.topic, paths: query.paths, settledOnly: false };
      const sources = documents && (await consult(session.context.cwd, documents, topic, limit));
      const status = decisions.length + (sources?.length ?? 0) > 0 ? 'found' : 'none';
      const next = sources?.length ? 'next.found_sources' : (`next.${status}` as const);
      return { status, decisions, ...(sources && { sources }), next: text(next) };
    });
  }

  /**
   * Lists what the specs and ADRs leave open, who would decide each, and what was asked about it already, with the
   * answers that are not in their document yet. Asks nobody.
   */
  async gaps({ paths = [], limit = Infinity }: GapsRequest = {}): Promise<WithFollowUps<GapsResult>> {
    return this.agentCall<GapsResult>(async ({ config, context, log, tickets }) => {
      const today = isoTime(this.options.now()).slice(0, 10);
      const decisions = log.list();
      const recorded = new Set(decisions.map(({ id }) => id));
      const open = (await tickets.list()).filter(({ id }) => !recorded.has(id));
      const items = [...decisions.map((decision) => foundDecision(decision, today)), ...open.map(foundTicket)];
      const gaps = openGaps(sourceDocuments(context.cwd, config) ?? [], items, config, paths);
      const wanted = (decision: Decision) => paths.length === 0 || paths.some((path) => completes(decision, path));
      const answers = undocumented(context.cwd, decisions.filter(wanted));
      const status = gaps.length + answers.length > 0 ? 'found' : 'none';
      const next = text(status === 'found' ? 'next.gaps' : 'next.gaps_none');
      return { status, gaps: gaps.slice(0, limit), total: gaps.length, undocumented: answers, next };
    });
  }

  /** Lists every recorded decision, newest first, and asks nobody. */
  async list(): Promise<WithFollowUps<FindResult>> {
    return this.agentCall<FindResult>(async ({ log }) => {
      const today = isoTime(this.options.now()).slice(0, 10);
      const decisions = log
        .list()
        .sort((a, b) => b.decidedAt.localeCompare(a.decidedAt))
        .map((decision) => foundDecision(decision, today));
      const status = decisions.length > 0 ? 'found' : 'none';
      return { status, decisions, next: text(`next.${status}`) };
    });
  }

  private async guard(
    session: Session,
    request: Pick<AskRequest, 'question' | 'kind' | 'paths' | 'origin' | 'confirmNew' | 'supersedes'>,
    route: Route,
    asker: Pick<Decision, 'priority' | 'askedBy'>,
  ): Promise<Existing | undefined> {
    if (request.confirmNew) return undefined;
    const { maxResults, minSharedTokens } = DEFAULTS.guard;
    const related = await this.search(session, request, route, { limit: maxResults, minSharedTokens });
    const [match] = related;
    if (match) {
      const matched = session.log.get(match.id) ?? (await session.tickets.get(match.id));
      const hit = { ...asker, id: match.id, matchState: match.state, matchAskedBy: matched?.askedBy };
      await this.event(session, 'guard_hit', hit);
    }
    const documents = sourceDocuments(session.context.cwd, session.config);
    if (documents === undefined) return match && { related };
    const topic = { text: request.question, origin: request.origin, settledOnly: true };
    const sources = await consult(session.context.cwd, documents, topic, DEFAULTS.sources.guard.limit);
    if (sources.length > 0 && !match) await this.event(session, 'guard_hit', asker);
    return related.length + sources.length > 0 ? { related, sources } : undefined;
  }

  private async search(
    session: Session,
    request: Pick<AskRequest, 'question' | 'kind' | 'paths' | 'supersedes'>,
    route: Route,
    { limit, minSharedTokens, among }: { limit: number; minSharedTokens: number; among?: ReadonlySet<string> },
  ): Promise<Related[]> {
    const decisions = session.log.list();
    const recorded = new Set(decisions.map(({ id }) => id));
    const open = (await session.tickets.list()).filter(({ id }) => !recorded.has(id));
    const candidates = [...decisions, ...open].filter(
      ({ id }) => id !== request.supersedes && (among?.has(id) ?? true),
    );
    const { question, kind, paths } = request;
    const [area, includeSuperseded, now] = [route.area?.name, among !== undefined, this.options.now()];
    const query = { text: question, kind, paths, area, minSharedTokens, includeSuperseded, now };
    return findRelated(candidates, query, limit);
  }

  private async wait(session: Session, ticket: Ticket, untilMs: number): Promise<Progress> {
    const { now, sleep } = this.options;
    const progress = (current: Ticket) => this.progress(stoppingWhenDown(session), current);
    let state = await progress(ticket);
    for (let left = untilMs - now().getTime(); left > 0 && 'ticket' in state; left = untilMs - now().getTime()) {
      await sleep(Math.min(DEFAULTS.sync.pollIntervalMs, left));
      state = await progress((await session.tickets.get(ticket.id)) ?? state.ticket);
    }
    return state;
  }

  private async pollPastGrace(session: Session, ticket: Ticket): Promise<{ answer?: Answer; ticket: Ticket }> {
    let answer: Answer | null;
    try {
      answer = await transportOf(session, ticket).poll(ticket, session.context);
    } catch {
      return { ticket };
    }
    if (answer && !canTakeBack(answer)) return { answer, ticket };
    const { seenAnswer, ...unseen } = ticket;
    if (!answer) return { ticket: unseen };
    const now = this.options.now();
    const seen = seenAnswer && sameAnswer(seenAnswer.answer, answer) ? seenAnswer : { answer, seenAt: isoTime(now) };
    if (now.getTime() - Date.parse(seen.seenAt) >= DEFAULTS.slack.graceMs) {
      return { answer: { ...answer, at: seen.seenAt }, ticket: unseen };
    }
    return { ticket: { ...ticket, seenAnswer: seen } };
  }

  private async progress(session: Session, listed: Ticket): Promise<Progress> {
    const previous = session.log.get(listed.id);
    const { answer, ticket } = await this.pollPastGrace(session, listed);
    const route = this.route(session, ticket);
    if (answer) return { ...(await this.settle(session, ticket, previous, answer)), route };
    if (previous && previous.status !== 'assumed') {
      await this.close(session, ticket, previous);
      return { decision: previous, route };
    }
    const heard = forAgent(ticket) ? await this.takeAgentAnswer(session, ticket, route, previous) : undefined;
    if (heard && 'ticket' in heard) return { ticket: heard.ticket, route: personRoute(route, heard.ticket) };
    if (heard) return { ...heard, route };
    const routed = await this.reroute(session, listed, ticket, route);
    if (routed === undefined) return { ticket, route: personRoute(route, ticket) };
    const awaiting = route.decider.key;
    const latest = previous?.awaiting === undefined ? previous : session.log.get(ticket.id);
    const stale = latest?.status === 'assumed' && latest.awaiting !== undefined && latest.awaiting !== awaiting;
    const assumed = stale ? session.log.write({ ...latest, awaiting }) : (latest ?? noted(routed));
    const assumption = assumed ? { decision: assumed } : await this.fallBack(session, routed);
    return assumption ? { ...assumption, route } : { ticket: routed, route: personRoute(route, routed) };
  }

  private async takeAgentAnswer(
    session: Session,
    ticket: Ticket,
    route: Route,
    previous: Decision | undefined,
  ): Promise<Settled | { ticket: Ticket } | undefined> {
    const { agent } = route;
    if (agent?.key !== ticket.decider) return undefined;
    const given = await session.agents.read(ticket.id);
    if (!given) {
      const waited = this.options.now().getTime() - Date.parse(ticket.askedAt);
      if (waited < agent.answerWithinMs) return undefined;
      await this.handedOver(session, ticket, 'slow');
      return { ticket: await this.toPerson(session, ticket, route) };
    }
    const answer = choosingOption(ticket.options, given);
    const checked = checkAgentAnswer(ticket, asDecideResponse(answer), { by: agent.key, at: answer.at });
    if (!checked.ok || answer.by !== agent.key) {
      await this.handedOver(session, ticket, 'invalid');
      return { ticket: await this.toPerson(session, ticket, route) };
    }
    if (answer.escalate || answer.confidence < agent.confidenceMin) {
      await this.handedOver(session, ticket, answer.escalate ? 'escalate' : 'unsure');
      return { ticket: await this.toPerson(session, { ...ticket, agentAnswer: answer }, route) };
    }
    await this.event(session, 'agent_answered', { ...ticket, assumedBy: agent.key });
    const awaiting = route.decider.key;
    const assumption = agentAssumption(ticket, previous, { agent, answer, awaiting });
    const recommendation = answer.option ?? answer.text;
    const answered: Ticket = { ...ticket, agentAnswer: answer, recommendation };
    if (agent.confirm) {
      const recorded = session.log.write(assumption);
      await this.toPerson(session, answered, route, true);
      return { decision: recorded, recorded: true };
    }
    const recorded = session.log.write({
      ...assumption,
      status: 'decided',
      chosen: answer.option,
      customAnswer: answer.option === undefined ? true : undefined,
      assumed: undefined,
      awaiting: undefined,
    });
    await this.close(session, ticket, recorded);
    await this.tellAboutAgentDecision(session, answered, route);
    return { decision: recorded, recorded: true };
  }

  private async reachAgent(session: Session, ticket: Ticket, route: Route, agent: CommandDecider): Promise<void> {
    const env = this.options.env ?? process.env;
    const { cwd } = session.context;
    const sources = await sourcesForAgent(cwd, sourceDocuments(cwd, session.config), ticket);
    const ran = await runAdapter(agent.run, decideRequest(ticket, sources), { cwd, env, timeoutMs: agent.timeoutMs });
    const from = { by: ticket.decider, at: isoTime(this.options.now()) };
    const checked = ran.ok ? checkAgentAnswer(ticket, ran.response, from) : undefined;
    if (checked?.ok) return session.agents.answer(ticket.id, checked.answer);
    await this.handedOver(session, ticket, checked ? 'invalid' : 'failed');
    await this.toPerson(session, ticket, route);
  }

  private async handedOver(session: Session, ticket: Ticket, cause: HandOverCause): Promise<void> {
    await this.event(session, 'handed_over', { ...ticket, cause });
  }

  private async tellAboutAgentDecision(session: Session, ticket: Ticket, route: Route): Promise<void> {
    const person = route.decider.key;
    const because = becauseForPerson(route, ticket, true);
    const note: Ticket = { ...ticket, priority: 'fyi', decider: person, because };
    await session.askingTransport.post(note, session.context).catch(() => undefined);
  }

  private async toPerson(session: Session, ticket: Ticket, route: Route, answered = false): Promise<Ticket> {
    const changes: Partial<Ticket> = {
      area: route.area?.name,
      decider: route.decider.key,
      because: becauseForPerson(route, ticket, answered),
      agentAnswer: ticket.agentAnswer,
      recommendation: ticket.recommendation,
      transport: session.askingTransport.name,
      ref: undefined,
    };
    const moved = await this.updateLatest(session, ticket.id, (current) => ({ ...current, ...changes }));
    await session.agents.remove(ticket.id);
    if (moved === undefined) return { ...ticket, ...changes };
    return (await this.redeliver(session, moved)) ?? moved;
  }

  private async fallBack(session: Session, ticket: Ticket): Promise<Settled | undefined> {
    const { fallback } = session.config;
    const { priority, recommendation, kind } = ticket;
    const waitsForAPerson =
      ticket.deferred !== undefined ||
      fallback.mode === 'wait' ||
      recommendation === undefined ||
      (kind !== undefined && fallback.neverAssume.includes(kind));
    const overdue = this.options.now().getTime() - Date.parse(ticket.askedAt) >= fallback.afterMs;
    if (!stopsWork(priority) || forAgent(ticket) || waitsForAPerson || !overdue) return undefined;
    const assumption = assumeRecommendation(ticket, recommended(ticket.options, recommendation), ticket.decider);
    const recorded = session.log.write({ ...assumption, timedOut: true }, { exclusive: true });
    if (recorded) {
      await this.event(session, 'assumed', ticket);
      return { decision: recorded, recorded: true };
    }
    const decision = session.log.get(ticket.id);
    return decision && { decision };
  }

  private async settle(
    session: Session,
    ticket: Ticket,
    previous: Decision | undefined,
    answer: Answer,
  ): Promise<Settled> {
    const stands =
      previous?.status === 'superseded' || (previous?.status === 'decided' && answer.by !== ticket.decider);
    if (previous && stands) {
      await this.close(session, ticket, previous);
      return { decision: previous };
    }
    const build = (latest: Decision | undefined) => decide(asked(ticket), latest, answer);
    return { decision: await this.recordAnswer(session, ticket.id, build, ticket), recorded: true };
  }

  private async reroute(session: Session, saved: Ticket, ticket: Ticket, route: Route): Promise<Ticket | undefined> {
    const placement = this.placement(session, ticket, route);
    const moved = placement.transport !== ticket.transport;
    const changes: Partial<Ticket> = { ...placement, seenAnswer: ticket.seenAnswer };
    if (moved) changes.ref = undefined;
    if (JSON.stringify({ ...ticket, ...changes }) === JSON.stringify(saved)) return saved;
    const updated = await this.updateLatest(session, ticket.id, (current) => ({ ...current, ...changes }));
    return moved && updated ? ((await this.redeliver(session, updated)) ?? updated) : updated;
  }

  private placement(session: Session, ticket: Ticket, route: Route): Placement {
    const area = route.area?.name;
    const staysWithAgent = forAgent(ticket) && route.agent?.key === ticket.decider;
    if (staysWithAgent) {
      return { area, decider: ticket.decider, because: route.because, transport: AGENT_TRANSPORT };
    }
    const transport = forAgent(ticket) ? session.askingTransport.name : ticket.transport;
    const sameRoute = ticket.decider === route.decider.key && ticket.because.startsWith(`${route.because}. `);
    const because =
      !forAgent(ticket) && sameRoute
        ? ticket.because
        : becauseForPerson(route, ticket, this.awaitsConfirmation(session, ticket));
    return { area, decider: route.decider.key, because, transport };
  }

  /**
   * Returns where the question named by the ticket stands, after waiting up to `waitSeconds` for an answer, and puts
   * its decision file into this worktree. With `resolve`, also closes the follow-up of its decision. Without a ticket,
   * lists every open question, oldest first.
   */
  async check(request: CheckRequest = {}): Promise<WithFollowUps<CheckResult>> {
    return this.agentCall<CheckResult>(async (session, started) => {
      if (request.ticket !== undefined) return this.checkOne(session, request.ticket, request, started);
      return { status: 'open', tickets: await session.tickets.list(), next: text('next.open') };
    });
  }

  private async checkOne(session: Session, id: string, request: CheckRequest, started: number): Promise<CheckResult> {
    const known = ID_PATTERN.test(id);
    const ticket = known ? await session.tickets.get(id) : undefined;
    const recorded = known && !ticket ? session.log.get(id) : undefined;
    let state: Progress;
    if (ticket) {
      const { waitSeconds = DEFAULTS.check.waitSeconds } = request;
      const waitMs = Math.min(waitSeconds, DEFAULTS.check.maxWaitSeconds) * 1000;
      state = await this.wait(session, ticket, started + waitMs);
    } else if (recorded) {
      state = { decision: recorded, route: this.route(session, recorded) };
    } else {
      const messages = [text('check.ticket_missing', { id })];
      return { status: 'refused', reason: 'invalid', messages, next: text('next.refused_invalid') };
    }
    if ('decision' in state) session.log.adopt(id);
    if (request.resolve && 'decision' in state && state.decision.followUp === 'open') {
      state = { ...state, decision: session.log.write({ ...state.decision, followUp: 'done' }) };
    }
    const latest = 'decision' in state ? { ...state, decision: newest(session.log, state.decision) } : state;
    return completing(session.context.cwd, latest);
  }

  /**
   * Closes the loop between an answer and the document it completes, for a person who saw that the document needs no
   * link to it.
   */
  async closeDocument(id: string): Promise<Decision> {
    if (!ID_PATTERN.test(id)) throw new NotMyCallError(text('error.decision_id', { id }));
    const { context, log } = await this.session();
    const decision = log.get(id);
    if (decision === undefined || undocumented(context.cwd, [decision]).length === 0) {
      throw new NotMyCallError(text('error.document_closed', { id }));
    }
    return log.write({ ...decision, documented: true });
  }

  /** Closes the follow-up of a decision, for a person who saw that the code now matches it. */
  async resolve(id: string): Promise<Decision> {
    if (!ID_PATTERN.test(id)) throw new NotMyCallError(text('error.decision_id', { id }));
    const { log } = await this.session();
    const decision = log.get(id);
    if (decision?.followUp !== 'open') throw new NotMyCallError(text('error.follow_up_missing', { id }));
    return log.write({ ...decision, followUp: 'done' });
  }

  /** Returns who decides a question of this kind about these paths, and why, and asks nobody. */
  async who(query: RouteQuery): Promise<WithFollowUps<WhoResult>> {
    return this.agentCall<WhoResult>(async (session) => {
      const route = this.route(session, query);
      return { status: 'route', route, next: text('next.route') };
    });
  }

  /**
   * Records the answers given since the last sync, whatever the interval since, routes the questions still open again
   * by NOTMYCALL.yml, and falls back on those nobody answered in time.
   */
  async sync(): Promise<SyncResult> {
    return this.syncWith(await this.session());
  }

  private async syncWith(session: Session): Promise<SyncResult> {
    const syncing = stoppingWhenDown(session);
    const result: SyncResult = { recorded: [] };
    for (const listed of await session.tickets.list()) {
      const ticket = listed.ref === undefined ? await this.redeliver(syncing, listed) : listed;
      if (!ticket || (ticket.priority === 'fyi' && session.log.get(ticket.id))) continue;
      const state = await this.progress(syncing, ticket);
      if ('decision' in state && state.recorded) result.recorded.push(state.decision);
    }
    return result;
  }

  /**
   * Syncs at once and then every minute, skipping the throttle, until the signal aborts; it returns as soon as that
   * happens. A tick that fails is skipped and never ends the loop.
   */
  async watch({ signal, onlyWhileWaiting = false, onSync, onError }: WatchOptions = {}): Promise<void> {
    const stopped = new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
    while (!signal?.aborted) {
      try {
        const result = await this.tick(onlyWhileWaiting);
        if (result) onSync?.(result);
      } catch (error) {
        onError?.(error);
      }
      if (signal?.aborted) return;
      await Promise.race([this.options.sleep(DEFAULTS.sync.timerMs), stopped]);
    }
  }

  private async tick(onlyWhileWaiting: boolean): Promise<SyncResult | undefined> {
    const session = await this.session();
    const open = await session.tickets.list();
    if (onlyWhileWaiting && !open.some(({ priority }) => stopsWork(priority))) return undefined;
    return this.syncWith(session);
  }

  private awaitsConfirmation({ log }: Session, { id }: Ticket): boolean {
    const decision = log.get(id);
    return decision?.status === 'assumed' && decision.assumedBy !== undefined;
  }

  private async redeliver(session: Session, { id }: Ticket): Promise<Ticket | undefined> {
    const { tickets } = session;
    if (!(await tickets.claimDelivery(id, this.options.now()))) return undefined;
    try {
      const ticket = await tickets.get(id);
      if (ticket?.ref !== undefined) return ticket;
      if (ticket === undefined) return undefined;
      const delivery = await this.deliver(session, ticket);
      if ('failure' in delivery) return ticket;
      await this.event(session, 'delivered', ticket);
      return delivery.delivered;
    } finally {
      await tickets.releaseDelivery(id);
    }
  }

  /**
   * Records that the decider cannot decide the question yet, and why. It stays open, but no longer falls back to an
   * assumption. An answer already waiting in the inbox is recorded first, so none is left behind.
   */
  async defer(id: string, { by, reason }: DeferRequest): Promise<Ticket> {
    if (!ID_PATTERN.test(id)) throw new NotMyCallError(text('error.decision_id', { id }));
    if (reason.trim() === '') throw new NotMyCallError(text('error.defer_reason', { id }));
    const session = stoppingWhenDown(await this.session());
    const listed = await session.tickets.get(id);
    const { answer, ticket } = listed ? await this.pollPastGrace(session, listed) : {};
    if (ticket && answer) await this.settle(session, ticket, session.log.get(id), answer);
    const open = ticket && (await session.tickets.get(id));
    if (!open) throw new NotMyCallError(text('error.question_missing', { id, bin: BIN }));
    if (by !== open.decider) {
      throw new NotMyCallError(text('error.defer_person', { id, person: by, decider: open.decider }));
    }
    const { seenAnswer } = ticket;
    const deferred: Ticket = { ...open, seenAnswer, deferred: { by, reason, at: isoTime(this.options.now()) } };
    if (!(await this.saveWhileOpen(session, deferred))) {
      throw new NotMyCallError(text('error.question_missing', { id, bin: BIN }));
    }
    return deferred;
  }

  /**
   * Withdraws an open question: its ticket and any answer waiting in the inbox go, so a later answer finds no question.
   * An assumption made for it stays, awaiting nobody. A message already sent, as in Slack, is left as it is.
   */
  async cancel(id: string): Promise<Ticket> {
    if (!ID_PATTERN.test(id)) throw new NotMyCallError(text('error.decision_id', { id }));
    const { state, log, tickets, agents } = await this.session();
    const ticket = await tickets.get(id);
    if (!ticket) throw new NotMyCallError(text('error.question_missing', { id, bin: BIN }));
    await tickets.remove(id);
    await removeLocalAnswer(state, id);
    await agents.remove(id);
    const decision = log.get(id);
    if (decision?.status === 'assumed') log.write({ ...decision, awaiting: undefined });
    return ticket;
  }

  /**
   * Keeps the answer of an agent decider for sync to record. An answer to a question that is no longer with that agent
   * is refused, and logged as late when the agent had been asked it. An answer that fails the checks is refused and
   * kept nowhere, so the agent can answer again. `option` is zero-based.
   */
  async answerAsAgent(id: string, answer: AgentAnswer): Promise<void> {
    const session = await this.session();
    const ticket = ID_PATTERN.test(id) ? await session.tickets.get(id) : undefined;
    const waiting = ticket !== undefined && forAgent(ticket) && ticket.decider === answer.by;
    const asked = waiting ? undefined : await this.askedAgent(session, id, answer.by);
    if (asked) await this.event(session, 'agent_late', asked);
    if (waiting) {
      const checked = checkAgentAnswer(ticket, asDecideResponse(answer), { by: answer.by, at: answer.at });
      if (!checked.ok) throw new NotMyCallError(checked.messages.join('\n'));
    }
    await session.agents.answer(id, answer);
  }

  private async askedAgent({ state }: Session, id: string, agent: string): Promise<LogEvent | undefined> {
    const events = await readEvents(state);
    return events.find((event) => event.event === 'agent_asked' && event.id === id && event.decider === agent);
  }

  /**
   * Records a person's answer to an open question, or to an assumption that has no ticket here, and returns the
   * decision. The decider may also answer a question they already decided, when they change their mind. `option` is
   * zero-based.
   */
  async answer(id: string, reply: Pick<Answer, 'option' | 'text' | 'by'>): Promise<Decision> {
    if (!ID_PATTERN.test(id)) throw new NotMyCallError(text('error.decision_id', { id }));
    const session = await this.session();
    const previous = session.log.get(id);
    const ticket = await session.tickets.get(id);
    const question = previous?.status === 'superseded' ? undefined : ticket ? asked(ticket) : previous;
    if (question === undefined) throw new NotMyCallError(text('error.question_missing', { id, bin: BIN }));
    const answer: Answer = { ...reply, at: isoTime(this.options.now()), via: 'cli' };
    const answerers = this.answerers(session, ticket, previous);
    if (answerers !== undefined && !answerers.includes(answer.by)) {
      throw new NotMyCallError(text('error.answer_person', { id, person: answer.by, decider: answerers[0] }));
    }
    chosen(question, answer);
    if (ticket && transportOf(session, ticket) instanceof LocalTransport) {
      await writeLocalAnswer(session.state, id, answer);
    }
    return this.recordAnswer(stoppingWhenDown(session), id, (latest) => decide(question, latest, answer), ticket);
  }

  private answerers(
    session: Session,
    ticket: Ticket | undefined,
    previous: Decision | undefined,
  ): [string, ...string[]] | undefined {
    if (previous?.status === 'decided') return [ticket?.decider ?? this.route(session, previous).decider.key];
    if (ticket && forAgent(ticket)) return [this.route(session, ticket).decider.key];
    if (ticket) return [ticket.decider];
    return previous?.awaiting === undefined ? undefined : [previous.awaiting];
  }

  /**
   * Writes down a decision a person stated in chat, as decided by them. Like a question, it first returns the related
   * decisions and open questions, unless the request confirms that the decision is new.
   */
  async record(request: RecordRequest): Promise<WithFollowUps<RecordResult>> {
    return this.agentCall(
      (session) => this.recordWith(session, request),
      secrets(recordFields(request)),
    );
  }

  private async recordWith(session: Session, request: RecordRequest): Promise<RecordResult> {
    const { config, log, tickets, askingTransport } = session;
    const people = Object.keys(config.people);
    const { origin, problems: originProblems } = originOf(session.context.cwd, request.origin);
    const messages = [...recordProblems(request, people), ...originProblems];
    if (messages.length > 0) {
      return { status: 'refused', reason: 'invalid', messages, next: text('next.refused_invalid') };
    }
    const now = this.options.now();
    const paths = posixPaths(request.paths);
    const route = this.route(session, { kind: request.kind, paths });
    const askedBy = request.askedBy ?? DEFAULTS.askedBy;
    const existing = await this.guard(session, { ...request, paths, origin }, route, { askedBy });
    if (existing) {
      const next = existing.sources?.length ? 'next.review_existing_record_sources' : 'next.review_existing_record';
      return { status: 'review_existing', ...existing, next: text(next) };
    }
    const { title, question, context, kind } = request;
    const saidBy = request.saidBy ?? people[0]!;
    const decidedAt = isoTime(now);
    const reservation: Omit<Ticket, 'id'> = {
      title,
      question,
      priority: 'fyi',
      decider: saidBy,
      because: route.because,
      askedBy,
      askedAt: decidedAt,
      transport: askingTransport.name,
    };
    const { id } = await this.reserveId(session, reservation, now);
    const decision = log.write({
      id,
      status: 'decided',
      title,
      question,
      decision: request.decision,
      context,
      kind,
      areas: route.area && [route.area.name],
      paths,
      origin,
      decidedBy: saidBy,
      via: 'chat',
      askedBy,
      decidedAt,
    });
    log.adopt(id);
    await tickets.remove(id);
    await this.event(session, 'recorded', { ...decision, decider: decision.decidedBy });
    const file = decision.file!;
    const [open] = undocumented(session.context.cwd, [decision]);
    const next = open ? text('next.recorded_undocumented', { file, origin: open.origin! }) : text('next.recorded', { file });
    return { status: 'recorded', decision, next };
  }

  private async recordAnswer(
    session: Session,
    id: string,
    build: (previous: Decision | undefined) => Decision,
    ticket?: Ticket,
  ): Promise<Decision> {
    const { log } = session;
    const previous = log.get(id) ?? noted(ticket);
    const decision = build(previous);
    const reopened = decision.supersedes === undefined ? undefined : log.get(decision.supersedes);
    const recorded = log.write(decision);
    if (reopened) log.supersede(reopened.id, recorded.id);
    if (ticket) await this.close(session, ticket, recorded);
    const answered = { ...recorded, decider: recorded.decidedBy };
    await this.event(session, 'answered', answered);
    if (unconfirmedAgentChoice(previous)) {
      await this.event(session, recorded.overturned ? 'overturned' : 'confirmed', answered);
    }
    return recorded;
  }

  private async close(session: Session, ticket: Ticket, decision: Decision): Promise<void> {
    await session.tickets.remove(ticket.id);
    await session.agents.remove(ticket.id);
    await transportOf(session, ticket).confirm?.(ticket, decision, session.context);
  }

  private async saveWhileOpen(session: Session, ticket: Ticket): Promise<boolean> {
    await session.tickets.save(ticket);
    const decision = session.log.get(ticket.id);
    if (decision === undefined || decision.status === 'assumed') return true;
    await session.tickets.remove(ticket.id);
    return false;
  }

  private async reserveId(
    { log, tickets }: Session,
    question: Omit<Ticket, 'id'>,
    now: Date,
    assume?: (id: string) => Decision,
  ): Promise<{ id: string; assumption?: Decision }> {
    const taken = new Set<string>();
    for (;;) {
      const id = log.makeId(question, now, (candidate) => !taken.has(candidate));
      if (await tickets.create({ ...question, id })) {
        if (assume === undefined) {
          if (log.get(id) === undefined) return { id };
        } else {
          const assumption = log.write(assume(id), { exclusive: true });
          if (assumption) {
            log.adopt(id);
            return { id, assumption };
          }
        }
        await tickets.remove(id);
      }
      taken.add(id);
    }
  }

  private route({ config }: Session, { kind, paths, priority, askedBy, supersedes }: Routed): Route {
    const route = resolveRoute(config, { kind, paths: posixPaths(paths), priority, askedBy });
    const { agent } = route;
    if (agent === undefined || (supersedes === undefined && priority !== 'fyi')) return route;
    const words = { because: route.because, agent: agent.key, person: route.decider.key };
    const because = text(supersedes ? 'because.reopened' : 'because.agent_without', words);
    return { ...route, agent: undefined, because };
  }

  private async event(
    session: Session,
    event: LogEvent['event'],
    { id, priority, askedBy, decider, cause, assumedBy, matchState, matchAskedBy }: Omit<LogEvent, 'at' | 'event'>,
  ): Promise<void> {
    const at = isoTime(this.options.now());
    const fields = { id, priority, askedBy, decider, cause, assumedBy, matchState, matchAskedBy };
    await appendEvent(session.state, { at, event, ...fields });
  }

  private async agentCall<T>(
    work: (session: Session, started: number) => Promise<T>,
    refused?: Refused,
  ): Promise<WithFollowUps<T | Refused>> {
    const started = this.options.now().getTime();
    let session: Session;
    try {
      session = await this.session();
    } catch (error) {
      if (!(error instanceof NotMyCallError)) throw error;
      const next = error.hint ?? text('config.invalid_file', { file: CONFIG_FILE });
      return { status: 'refused', reason: 'config', messages: error.message.split('\n'), next, openFollowUps: [] };
    }
    if (refused) return { ...refused, openFollowUps: this.openFollowUps(session) };
    if (await syncDue(session.state, this.options.now(), DEFAULTS.sync.throttleMs)) {
      await this.syncWith(session);
    }
    const result = await work(session, started);
    return { ...result, openFollowUps: this.openFollowUps(session) };
  }

  private openFollowUps({ log }: Session): Decision[] {
    return log.list().filter(({ status, followUp }) => status !== 'superseded' && followUp === 'open');
  }

  private async session(): Promise<Session> {
    const { cwd, now } = this.options;
    const config = await loadConfig(cwd);
    const root = await repoRoot(cwd);
    const state = await stateDir(cwd);
    const local = new LocalTransport(state);
    const agents = new AgentInbox(state);
    const transports = [local, this.slack, agentInboxTransport(agents)];
    return {
      config,
      state,
      log: new DecisionLog(root, state, config.decisionsDir),
      tickets: new TicketStore(state),
      agents,
      askingTransport: config.notify.via === 'slack' ? this.slack : local,
      transports: new Map<string, Transport>(transports.map((transport) => [transport.name, transport])),
      context: { config, cwd: root, now },
    };
  }
}
