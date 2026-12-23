import { posix } from 'node:path';
import { undocumented } from './completion.js';
import { branchChanges, type GitContext, repoPath, within } from './history.js';
import { CONFIG_FILE } from './names.js';
import { matchArea } from './routing.js';
import { text } from './texts.js';
import {
  asksExactly,
  botOf,
  mayAskFor,
  NUMBERS,
  parseReply,
  type SlackApi,
  TOKEN_VARIABLE,
} from './transports/slack.js';
import { type Area, type Config, type Decision, type DecisionVia, NotMyCallError } from './types.js';
import { choosingOption } from './values.js';

const FALLBACK_BASES = ['origin/HEAD', 'main', 'master'];
const VERIFIABLE: readonly DecisionVia[] = ['slack-reaction', 'slack-reply'];
const CONFIG_NAMES = new Set(['.yml', '.yaml'].map((extension) => CONFIG_FILE.replace(/\.yml$/, extension)));

export async function defaultBase({ git, root }: GitContext, pullRequestBase?: string): Promise<string> {
  if (pullRequestBase) return `origin/${pullRequestBase}`;
  for (const ref of FALLBACK_BASES) {
    const found = await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], root).then(
      () => true,
      () => false,
    );
    if (found) return ref;
  }
  throw new NotMyCallError(text('ci.base_missing'));
}

export interface BranchCheck {
  base: string;
  mergeBase: string;
  waiting: Decision[];
  followUps: Decision[];
  verifiable: Decision[];
  unverified: Decision[];
  /** Answers that the document they complete does not say yet. */
  undocumented: Decision[];
  files: string[];
  configFiles: string[];
  archives: string[];
}

export async function checkBranch(base: string, decisions: Decision[], context: GitContext): Promise<BranchCheck> {
  const { start, added, changed, archives } = await branchChanges(base, decisions, context);
  const branch = [...added, ...changed];
  const waiting = branch.filter(({ status, awaiting }) => status === 'assumed' && awaiting !== undefined);
  const recorded = branch.filter((decision) => !waiting.includes(decision));
  const verifiable = recorded.filter(({ via }) => VERIFIABLE.includes(via));
  const unverified = recorded.filter(({ via }) => !VERIFIABLE.includes(via));
  const followUps = branch.filter(({ followUp }) => followUp === 'open');
  const files = await changedFiles(start, context);
  const configFiles = files.filter((file) => CONFIG_NAMES.has(posix.basename(file)));
  return {
    base,
    mergeBase: start,
    waiting,
    followUps,
    verifiable,
    unverified,
    undocumented: undocumented(context.root, branch),
    files,
    configFiles,
    archives,
  };
}

export function failsStrict({ waiting, followUps }: BranchCheck): boolean {
  return waiting.length > 0 || followUps.length > 0;
}

async function changedFiles(start: string, { git, root }: GitContext): Promise<string[]> {
  const names = await git(['diff', '--name-only', '-z', '--no-renames', start, 'HEAD'], root);
  return names.split('\0').filter(Boolean);
}

export function requiredAreas(config: Pick<Config, 'areas' | 'ci'>, everywhere: boolean): Area[] {
  const byDefault = everywhere || config.ci?.requireDecisions === true;
  return config.areas.filter((area) => area.requireDecision ?? byDefault);
}

export interface UndecidedArea {
  area: string;
  owner: string;
  files: string[];
}

function decidesFor(decision: Decision, area: Area, files: string[], areas: Area[]): boolean {
  if (decision.areas?.includes(area.name) || decision.kind === area.name) return true;
  return (decision.paths ?? [])
    .map(repoPath)
    .some((path) => matchArea(areas, [path]) === area || files.some((file) => within(path, file)));
}

export function undecidedAreas(
  check: BranchCheck,
  areas: Area[],
  required: readonly Area[],
  decisionsDir: string,
): UndecidedArea[] {
  const dir = repoPath(decisionsDir);
  const changed = new Map<Area, string[]>();
  for (const file of check.files) {
    const area = within(dir, file) ? undefined : matchArea(areas, [file]);
    if (area !== undefined && required.includes(area)) changed.set(area, [...(changed.get(area) ?? []), file]);
  }
  const decisions = [...check.waiting, ...check.verifiable, ...check.unverified];
  return areas.flatMap((area) => {
    const files = changed.get(area);
    if (files === undefined || decisions.some((decision) => decidesFor(decision, area, files, areas))) return [];
    return [{ area: area.name, owner: area.owner, files: files.sort() }];
  });
}

export interface SlackProof {
  id: string;
  file?: string;
  problem?: string;
}

interface Link {
  channel: string;
  ts: string;
  /** The question a reply sits under; absent for a link to the question itself. */
  threadTs?: string;
}

const PERMALINK_PATH = /^\/archives\/([A-Z0-9]+)\/p(\d{7,})$/;
const MISSING_MESSAGE = new Set(['channel_not_found', 'message_not_found', 'thread_not_found']);

function slackTs(digits: string): string {
  return `${digits.slice(0, -6)}.${digits.slice(-6)}`;
}

function linkOf(evidence: string): Link | undefined {
  let url: URL;
  try {
    url = new URL(evidence);
  } catch {
    return undefined;
  }
  const path = PERMALINK_PATH.exec(url.pathname);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.slack.com') || path === null) return undefined;
  const threadTs = url.searchParams.get('thread_ts') ?? undefined;
  return { channel: path[1]!, ts: slackTs(path[2]!), ...(threadTs === undefined ? {} : { threadTs }) };
}

function readsAs(reply: string, decision: Decision): boolean {
  const answer = parseReply(reply, decision.options?.length ?? 0);
  if (answer === undefined) return false;
  if (answer.option === undefined && decision.customAnswer) return answer.text === decision.decision;
  const { option, text: note } = choosingOption(decision.options, answer);
  return option !== undefined && option === decision.chosen && note === decision.note;
}

async function threadOf(slack: SlackApi, channel: string, ts: string) {
  try {
    return (await slack.conversations.replies({ channel, ts })).messages ?? [];
  } catch (error) {
    if (MISSING_MESSAGE.has((error as { data?: { error?: string } }).data?.error ?? '')) return [];
    throw error;
  }
}

async function reacted(slack: SlackApi, channel: string, ts: string, emoji: string, member: string) {
  const { message } = await slack.reactions.get({ channel, timestamp: ts, full: true });
  return (message?.reactions ?? []).some(({ name, users = [] }) => name === emoji && users.includes(member));
}

async function problemWith(decision: Decision, config: Config, channel: string, slack: SlackApi, bot: string) {
  const { id, evidence, decidedBy: person, options, chosen } = decision;
  if (evidence === undefined) return text('ci.verify_evidence_missing');
  const link = linkOf(evidence);
  if (link === undefined) return text('ci.verify_evidence_invalid', { evidence });
  if (link.channel !== channel) return text('ci.verify_channel', { channel: link.channel, expected: channel });
  const questionTs = link.threadTs ?? link.ts;
  const thread = await threadOf(slack, channel, questionTs);
  const question = thread.find(({ ts }) => ts === questionTs);
  const linked = thread.find(({ ts }) => ts === link.ts);
  if (question === undefined || linked === undefined) return text('ci.verify_message_missing', { evidence });
  const { text: posted = '', user: poster } = question;
  if (!mayAskFor(posted, id)) return text('ci.verify_id', { evidence, id });
  if (poster !== bot) return text('ci.verify_poster', { evidence, variable: TOKEN_VARIABLE });
  if (!asksExactly(posted, decision)) return text('ci.verify_question', { evidence });
  if (chosen !== undefined && decision.decision !== options?.[chosen]) {
    return text('ci.verify_option', { option: chosen + 1 });
  }
  const member = config.people[person]?.slack;
  if (member === undefined) return text('slack.member_missing', { person, file: CONFIG_FILE });
  if (decision.via === 'slack-reaction') {
    if (linked !== question) return text('ci.verify_reaction_link', { evidence });
    if (chosen === undefined) return text('ci.verify_reaction_option');
    if (decision.note !== undefined) return text('ci.verify_reaction_note');
    const emoji = NUMBERS[chosen];
    if (emoji === undefined || !(await reacted(slack, channel, questionTs, emoji, member))) {
      return text('ci.verify_reaction', { person, option: chosen + 1 });
    }
    return undefined;
  }
  if (linked === question || linked.user !== member) return text('ci.verify_author', { person, evidence });
  if (!readsAs(linked.text ?? '', decision)) return text('ci.verify_answer', { evidence });
  return undefined;
}

export async function verifySlack(decisions: Decision[], config: Config, slack: SlackApi): Promise<SlackProof[]> {
  const channel = config.notify.slack?.channel;
  if (channel === undefined) throw new NotMyCallError(text('slack.channel_missing', { file: CONFIG_FILE }));
  const bot = await botOf(slack);
  const proofs: SlackProof[] = [];
  for (const decision of decisions) {
    const problem = await problemWith(decision, config, channel, slack, bot);
    const { id, file } = decision;
    proofs.push({ id, ...(file === undefined ? {} : { file }), ...(problem === undefined ? {} : { problem }) });
  }
  return proofs;
}
