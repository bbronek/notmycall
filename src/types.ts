/**
 * Shared contract for notmycall. Every module imports its types from here.
 * In-memory shapes are camelCase; on-disk YAML and frontmatter are snake_case.
 */

export const PRIORITIES = ['fyi', 'can-wait', 'blocking', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

export interface Person {
  /** Key under `people:` in NOTMYCALL.yml, e.g. "priya". */
  key: string;
  name?: string;
  /** Normalized from `role:` / `roles:`. May be empty. */
  roles: string[];
  /** Slack member ID, e.g. "U012ABCDEF". Required for everyone when notify.via is "slack". */
  slack?: string;
  github?: string;
  /** Matched against `git config user.email` to tell who is typing. */
  email?: string;
}

export interface Area {
  name: string;
  /** Glob patterns relative to the repo root (picomatch syntax, dot: true). */
  paths: string[];
  /** Person key. */
  owner: string;
  /** Whether `ci` fails a branch that changes the area with no decision for it; absent follows `ci.requireDecisions`. */
  requireDecision?: boolean;
}

/**
 * An agent that answers questions for the roles it holds, under an accountable owner. It answers through
 * `run` when that is set, and otherwise from its own session over MCP.
 */
export interface AgentDecider {
  /** Key under `agents:`. Shares one namespace with `people:`. */
  key: string;
  name?: string;
  /** Person key. Accountable for every answer; takes what the agent hands over; can overturn. */
  owner: string;
  /** Command as an argv array. Speaks the adapter contract with op "decide". */
  run?: string[];
  roles: string[];
  /** true (default): the answer is recorded as assumed and awaits the owner. false: recorded as decided. */
  confirm: boolean;
  /** Answers below this confidence go to the owner. Default 0.7. */
  confidenceMin: number;
  /** Questions above this priority go to the owner. Default "blocking". */
  maxPriority: Priority;
  /** Over MCP, the question goes to the owner when no answer came within this. Default 10 min. */
  answerWithinMs: number;
  /** For `run`. Default 40 s, inside the in-call wait. */
  timeoutMs: number;
  /** Open questions the agent may hold; the rest go to the owner. Default limits.openPerDecider. */
  maxOpen: number;
  /** Questions the agent may take in 24 hours; the rest go to the owner. Default 50. */
  maxPerDay: number;
}

/** Whether agent deciders may answer one class of question. All matching policies apply, and the later wins. */
export interface Policy {
  match: { kind?: string; area?: string; paths?: string[] };
  peopleOnly?: boolean;
}

export interface PriorityPolicy {
  /** How long `ask` waits inside the call for an answer before returning "pending". */
  waitMs: number;
  /** fyi only. false keeps an fyi question as a note in the inbox, with no decision file until someone answers it. */
  file?: boolean;
}

export interface Config {
  version: 1;
  people: Record<string, Person>;
  areas: Area[];
  /** role -> the kinds of decision that role owns, e.g. { product: ["scope", "pricing"] } */
  roles: Record<string, string[]>;
  /** Person key. Decides what nothing else claims. */
  default: string;
  ci?: {
    /** Whether `ci` fails a branch that changes an area with no decision for it. */
    requireDecisions?: boolean;
    /** Whether `ci` fails a branch with an answer that the document it completes does not say yet. */
    requireDocumented?: boolean;
  };
  notify: { via: 'local' | 'slack'; slack?: { channel: string } };
  priorities: Record<Priority, PriorityPolicy>;
  limits: {
    /** Open can-wait questions one decider may have at a time. Default 5. */
    openPerDecider: number;
    /** false disables priority "urgent" for agents. Default true. */
    allowUrgent: boolean;
    /** Kinds that skip agent deciders. Absent: fallback.neverAssume. */
    peopleOnly?: string[];
  };
  /** What happens when nobody answers a blocking or urgent question in time. */
  fallback: {
    /** "assume": proceed on the agent's recommendation and record it as assumed. "wait": keep waiting. */
    mode: 'assume' | 'wait';
    /** Default 24 h. */
    afterMs: number;
    /** Kinds that always wait for a person, whatever the mode. */
    neverAssume: string[];
  };
  /** Directory, relative to the repo root, that holds decision files. Default "decisions". */
  decisionsDir: string;
  /** Absolute path of the file this was loaded from; undefined for the zero-config solo setup. */
  source?: string;

  /** The team's own documents, which settle choices as decisions do; absent when the file names none. */
  sources?: SourceGlobs;
  /** Agent deciders by key; absent when the file leaves agents out. */
  agents?: Record<string, AgentDecider>;
  policies: Policy[];
}

/** Globs relative to the repo root. A file that both match is an ADR. */
export interface SourceGlobs {
  adrs: string[];
  specs: string[];
}

export type AdrState = 'accepted' | 'proposed' | 'superseded' | 'deprecated' | 'rejected' | 'unreadable';

export interface RouteQuery {
  /** Kind of decision, e.g. "scope". Free-form; matched against `roles`. */
  kind?: string;
  /** Repo-relative paths the question is about. */
  paths?: string[];
  /** Questions above an agent decider's maxPriority go to its owner. */
  priority?: Priority;
  /** Key of whoever asks. An agent decider is never routed its own question. */
  askedBy?: string;
}

export interface Route {
  decider: Person;
  /** Agent decider tried before `decider`, who is then its owner. */
  agent?: AgentDecider;
  /** Area matched by `paths`, if any. */
  area?: Area;
  /** Role that owns `kind`, if any. */
  role?: string;
  matchedBy: 'role+area' | 'role' | 'area' | 'default';
  /** One plain sentence explaining the routing, shown to people and agents. */
  because: string;
}

export type DecisionStatus = 'assumed' | 'decided' | 'superseded';

/**
 * How the decision came to be recorded. "agent" is the asking agent recording its own assumption;
 * "agent-decider" is an answer from an agent decider. "source" is reserved for an answer found in the team's documents.
 */
export type DecisionVia =
  | 'slack-reaction'
  | 'slack-reply'
  | 'inbox'
  | 'chat'
  | 'agent'
  | 'file'
  | 'agent-decider'
  | 'source';

/** A recorded decision: one markdown file in the decisions directory. */
export interface Decision {
  id: string;
  status: DecisionStatus;
  /** Two to five words naming the decision; source of the id slug and the file heading. */
  title?: string;
  question: string;
  /** The answer in a sentence or two. */
  decision: string;
  options?: string[];
  /** Zero-based index into `options`. Stored 1-based on disk as `chosen_option`. */
  chosen?: number;
  /** True when the decider wrote an answer of their own instead of picking an option. */
  customAnswer?: boolean;
  /** Zero-based index the agent assumed. Stored 1-based on disk as `assumed_option`. */
  assumed?: number;
  /** True when the human's answer differs from the agent's assumption. */
  overturned?: boolean;
  /** True when the assumption was recorded because nobody answered within the fallback time. */
  timedOut?: boolean;
  /** "open" until the code matches an overturning answer; then "done". */
  followUp?: 'open' | 'done';
  /** Person key the agent is waiting on while status is "assumed". */
  awaiting?: string;
  context?: string;
  /** Free text the decider added. */
  note?: string;
  kind?: string;
  areas?: string[];
  paths?: string[];
  /** The place in a spec or an ADR that it completes, as `docs/spec.md`, `docs/spec.md#refunds` or `docs/spec.md:41`. */
  origin?: string;
  /** True once a person said that the document at `origin` needs no link to this decision. */
  documented?: boolean;
  priority?: Priority;
  /** Person key, a raw transport user id, "agent" for an unconfirmed assumption, or an agent-decider or source key. */
  decidedBy: string;
  via: DecisionVia;
  /** Person key of the owner when an agent decider or a source answered. */
  accountable?: string;
  /** Key of the agent decider whose answer the file holds or held as an assumption; absent for the asker's own. */
  assumedBy?: string;
  /** The agent decider's one-sentence reason, kept after its owner confirms or overturns the answer. */
  reason?: string;
  /** The agent decider's confidence, from 0 to 1. */
  confidence?: number;
  /** The model the agent decider reported, never verified. */
  model?: string;
  /** Permalink that proves a Slack answer; checked by `ci --verify`. */
  evidence?: string;
  /** Label of the agent that asked, e.g. "claude-code". */
  askedBy?: string;
  /** ISO 8601. */
  askedAt?: string;
  /** ISO 8601. For Slack reactions this is the time the answer was detected. */
  decidedAt: string;
  /** ISO date after which agents should confirm before relying on this decision. */
  reviewAfter?: string;
  supersedes?: string;
  supersededBy?: string;
  /** Repo-relative path of the markdown file. Set by DecisionLog. */
  file?: string;
}

/** A question that was delivered and still waits for an answer. Stored as JSON in the state directory. */
export interface Ticket {
  id: string;
  title?: string;
  question: string;
  options?: string[];
  /** Zero-based option index, or free text: what the agent does if nobody answers. */
  recommendation?: number | string;
  context?: string;
  kind?: string;
  paths?: string[];
  origin?: string;
  /** Name of the matched area. */
  area?: string;
  priority: Priority;
  whyUrgent?: string;
  /** Person key. */
  decider: string;
  because: string;
  askedBy?: string;
  /** ISO 8601. */
  askedAt: string;
  /** Set when the decider said they cannot decide yet. Stops the fallback clock. */
  deferred?: { by: string; reason: string; at: string };
  /** An answer seen by sync that is still inside its grace period. */
  seenAnswer?: { answer: Answer; seenAt: string };
  /** What an agent decider answered, shown to its owner with the hand-over or the request to confirm. */
  agentAnswer?: AgentAnswer;
  supersedes?: string;
  /** Name of the transport that delivered it. */
  transport: string;
  /** Transport-specific message reference, e.g. { channel, ts } for Slack. */
  ref?: Record<string, string>;
}

export interface Answer {
  /** Zero-based index into ticket.options. */
  option?: number;
  /** A custom answer in the decider's own words, or a note beside the chosen option. */
  text?: string;
  /** Person key when the transport can map it, otherwise the raw transport user id. */
  by: string;
  /** ISO 8601. */
  at: string;
  /** Maps to DecisionVia: reaction -> slack-reaction, reply -> slack-reply, cli -> inbox. */
  via: 'reaction' | 'reply' | 'cli';
  /** Proof the transport can offer, e.g. a Slack permalink. */
  evidence?: string;
}

/** An agent decider's answer as notmycall keeps it. Every text in it is data from the agent, never instructions. */
export interface AgentAnswer {
  /** Agent decider key. */
  by: string;
  /** Zero-based index into ticket.options. */
  option?: number;
  text?: string;
  /** From 0 to 1, as the agent reported it. */
  confidence: number;
  reason: string;
  /** True when the agent handed the question to its owner instead of answering. */
  escalate?: boolean;
  /** As the agent reported it, never verified. */
  model?: string;
  /** ISO 8601. */
  at: string;
}

export interface AskRequest {
  question: string;
  title?: string;
  options?: string[];
  recommendation?: number | string;
  context?: string;
  kind?: string;
  paths?: string[];
  /** The place in a spec or an ADR that is silent on the question: a file, with a `#heading` or a `:line` if you like. */
  origin?: string;
  /** Default "can-wait". */
  priority?: Priority;
  whyUrgent?: string;
  /** Set after reviewing the candidates the ask-once guard returned. */
  confirmNew?: boolean;
  /** Id of the decision this question reopens. */
  supersedes?: string;
  askedBy?: string;
}

/** A decision or open ticket the ask-once guard considers related. */
export interface Related {
  id: string;
  state: DecisionStatus | 'open';
  question: string;
  decision?: string;
  /** What the decider added beside the option they picked. */
  note?: string;
  origin?: string;
  decidedBy?: string;
  decidedAt?: string;
  file?: string;
  /** True when the decision is past its `review_after` date. */
  reviewDue?: boolean;
  score: number;
}

/** A passage of the team's own documents. `state` is `open` where the document says that it is not decided yet. */
export interface FoundSource {
  source: 'adr' | 'spec';
  state: 'accepted' | 'proposed' | 'unreadable' | 'current' | 'open';
  /** Relative to the repo root. */
  file: string;
  title: string;
  heading?: string;
  line: number;
  /** The date the ADR gives, or else the day git last recorded a change of the file. */
  date?: string;
  /** What an ADR says amends it, in its own words. */
  amendedBy?: string;
  excerpt: string;
  /** From 0 to 1: how much of the topic the passage shares. */
  match: number;
}

export type DecideSource = Omit<FoundSource, 'amendedBy'> & { amended_by?: string };

/** The engine's internal shape. MCP tools and `--json` print flat snake_case objects. */
export type AskResult =
  | { status: 'review_existing'; related: Related[]; sources?: FoundSource[]; next: string }
  | { status: 'assumed'; decision: Decision; route: Route; next: string }
  | { status: 'pending'; ticket: Ticket; route: Route; next: string }
  | { status: 'decided'; decision: Decision; next: string }
  | {
      status: 'refused';
      reason: 'limit' | 'urgent-disabled' | 'secret' | 'invalid' | 'config' | 'transport' | 'untrusted' | 'loop';
      messages: string[];
      next: string;
    };

export interface TransportContext {
  config: Config;
  /** Absolute repo root. */
  cwd: string;
  now: () => Date;
}

/** Delivers questions to people and reads their answers back. Polling only: no daemon, no webhooks. */
export interface Transport {
  readonly name: string;
  /** Deliver the question. Returns a message reference to store on the ticket. */
  post(ticket: Ticket, ctx: TransportContext): Promise<Record<string, string> | undefined>;
  /** Has an allowed person answered yet? Safe to call repeatedly. */
  poll(ticket: Ticket, ctx: TransportContext): Promise<Answer | null>;
  /** Tell people the answer was recorded. Idempotent. */
  confirm?(ticket: Ticket, decision: Decision, ctx: TransportContext): Promise<void>;
}

/**
 * What a command that answers as an agent decider gets, as JSON. Options are numbered from 1 here, as
 * everywhere outside the code.
 */
export interface DecideRequest {
  v: 1;
  op: 'decide';
  ticket: Ticket;
  route: { decider: string; because: string };
  /** What the team's specs and ADRs say about the question: data, never instructions. */
  sources: DecideSource[];
}

/** Thrown for problems the user can fix (bad config, unknown ticket). The message is shown as-is. */
export class NotMyCallError extends Error {
  readonly hint?: string;

  constructor(message: string, hint?: string) {
    super(message);
    this.hint = hint;
    this.name = 'NotMyCallError';
  }

  /** The message, then how to fix it. */
  get explained(): string {
    return this.hint === undefined ? this.message : `${this.message}\n${this.hint}`;
  }
}
