import { readFile, stat } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import picomatch from 'picomatch';
import { parseDuration } from './config.js';
import { type DecisionRecord, recordsOfArchive, recordsOfFile } from './decisions.js';
import { DEFAULTS } from './defaults.js';
import { type ChangedCommit, type Commit, type Git, log, repoState } from './git.js';
import { parseOrigin } from './origin.js';
import type { LogEvent } from './state.js';
import { text } from './texts.js';
import {
  type Area,
  type Config,
  type Decision,
  type FoundSource,
  type DecisionVia,
  NotMyCallError,
  type Priority,
  type Related,
  type Ticket,
} from './types.js';
import { posixPath } from './values.js';

const HISTORY_STATUSES = ['assumed', 'decided', 'overturned', 'superseded'] as const;

export interface TimelineFilter {
  /** A date such as 2026-11-30, or a duration back from now such as 30d. */
  since?: string;
  /** A date, which counts in full, or a duration back from now. */
  until?: string;
  /** A person key, or a role that stands for the people who hold it. */
  by?: string;
  area?: string;
  /** One of HISTORY_STATUSES. "overturned" is a decided decision that overturned an assumption. */
  status?: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function time(field: 'since' | 'until', value: string, now: Date): number {
  const invalid = new NotMyCallError(text('history.time_invalid', { field, value }));
  if (DATE.test(value)) {
    const start = Date.parse(`${value}T00:00:00Z`);
    if (Number.isNaN(start) || new Date(start).toISOString().slice(0, 10) !== value) throw invalid;
    return field === 'until' ? start + DAY_MS : start;
  }
  try {
    return now.getTime() - parseDuration(value);
  } catch {
    throw invalid;
  }
}

const at = (decision: Decision) => Date.parse(decision.decidedAt) || 0;

function newestFirst(decisions: Decision[]): Decision[] {
  return [...decisions].sort((a, b) => at(b) - at(a) || a.id.localeCompare(b.id));
}

function hasStatus(decision: Decision, status: string): boolean {
  if (status === 'overturned') return decision.status === 'decided' && decision.overturned === true;
  return decision.status === status;
}

function peopleNamed(config: Pick<Config, 'people'>, by: string): Set<string> {
  const holders = Object.values(config.people).filter((person) => person.roles.includes(by));
  return new Set([by, ...holders.map((person) => person.key)]);
}

export function repoPath(path: string): string {
  const posix = posixPath(path).replace(/\/+$/, '');
  return posix === '.' ? '' : posix;
}

const decisionsPathspec = (dir: string) => ['--', repoPath(dir) || '.'];

const globs = (area: Area) => picomatch(area.paths, { dot: true, windows: false });

function inArea(config: Pick<Config, 'areas'>, decision: Decision, name: string): boolean {
  if (decision.areas?.includes(name)) return true;
  const area = config.areas.find((candidate) => candidate.name === name);
  if (area === undefined || !decision.paths?.length) return false;
  const matches = globs(area);
  return decision.paths.some((path) => matches(repoPath(path)));
}

/**
 * Decisions newest first, narrowed by the filter. A person matches the decisions they made, those that wait on them
 * and those they are accountable for.
 */
export function timeline(
  decisions: Decision[],
  filter: TimelineFilter,
  config: Pick<Config, 'people' | 'areas'>,
  now: Date,
): Decision[] {
  const { status, by, area } = filter;
  if (status !== undefined && !(HISTORY_STATUSES as readonly string[]).includes(status)) {
    throw new NotMyCallError(text('history.status_unknown', { value: status, statuses: HISTORY_STATUSES.join(', ') }));
  }
  const since = filter.since === undefined ? undefined : time('since', filter.since, now);
  const until = filter.until === undefined ? undefined : time('until', filter.until, now);
  const people = by === undefined ? undefined : peopleNamed(config, by);
  return newestFirst(
    decisions.filter((decision) => {
      if (since !== undefined && at(decision) < since) return false;
      if (until !== undefined && at(decision) >= until) return false;
      if (status !== undefined && !hasStatus(decision, status)) return false;
      if (area !== undefined && !inArea(config, decision, area)) return false;
      if (people === undefined) return true;
      return [decision.decidedBy, decision.awaiting, decision.accountable].some((key) => key && people.has(key));
    }),
  );
}

interface HistorySources {
  decisions: Decision[];
  tickets: Ticket[];
  events: LogEvent[];
}

type FactName =
  | 'asked'
  | 'assumed'
  | 'delivered'
  | 'deferred'
  | 'decided'
  | 'overturned'
  | 'follow_up_closed'
  | 'superseded';

/** One step in the story of a decision. Fields the files and the log do not hold are left out. */
export interface Fact {
  fact: FactName;
  /** ISO 8601. */
  at?: string;
  /** Who asked, decided or deferred. */
  by?: string;
  /** The person asked. */
  to?: string;
  answer?: string;
  via?: DecisionVia;
  priority?: Priority;
  reason?: string;
  timedOut?: boolean;
  supersededBy?: string;
}

export interface DecisionStory {
  id: string;
  decision?: Decision;
  ticket?: Ticket;
  /** In the order things happen to a decision, from the question to its replacement. */
  facts: Fact[];
  /** How many searches and guard checks in the event log turned this decision up. */
  found: number;
  /** False when the event log of this clone holds nothing on the id, as on a machine where nobody asked it. */
  logged: boolean;
}

function fact(fields: Fact): Fact {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Fact;
}

function assumption(decision: Decision, assumedAt: string | undefined): Fact | undefined {
  const { status, assumed, overturned, timedOut, options } = decision;
  if (status === 'assumed') {
    return fact({ fact: 'assumed', at: assumedAt ?? decision.decidedAt, answer: decision.decision, timedOut });
  }
  if (assumed === undefined && overturned === undefined && !timedOut) return undefined;
  const answer = assumed === undefined ? (overturned === false ? decision.decision : undefined) : options?.[assumed];
  return fact({ fact: 'assumed', at: assumedAt ?? decision.askedAt, answer, timedOut });
}

function outcome(decision: Decision, decisions: Decision[]): Fact[] {
  const { status, via, decidedAt, decidedBy, overturned, followUp, supersededBy } = decision;
  const facts: Fact[] = [];
  if (status !== 'assumed' && via !== 'agent') {
    facts.push(fact({ fact: 'decided', at: decidedAt, by: decidedBy, via, answer: decision.decision }));
    if (overturned) facts.push(fact({ fact: 'overturned', at: decidedAt, by: decidedBy }));
    if (followUp === 'done') facts.push({ fact: 'follow_up_closed' });
  }
  if (status === 'superseded') {
    const newer = decisions.find((candidate) => candidate.id === supersededBy);
    facts.push(fact({ fact: 'superseded', at: newer?.decidedAt, supersededBy }));
  }
  return facts;
}

/**
 * The story of one decision or open question, from its file, its open ticket and the event log of this clone.
 * Undefined when the id names neither.
 */
export function historyOf(id: string, { decisions, tickets, events }: HistorySources): DecisionStory | undefined {
  const decision = decisions.find((candidate) => candidate.id === id);
  const ticket = tickets.find((candidate) => candidate.id === id);
  if (decision === undefined && ticket === undefined) return undefined;
  const own = events.filter((event) => event.id === id);
  const logged = (name: LogEvent['event']) => own.filter((event) => event.event === name);
  const ask = logged('ask')[0];
  const askedAt = decision?.askedAt ?? ticket?.askedAt ?? ask?.at;
  const facts: Fact[] = [];
  if (askedAt !== undefined) {
    const by = decision?.askedBy ?? ticket?.askedBy ?? ask?.askedBy;
    const priority = decision?.priority ?? ticket?.priority ?? ask?.priority;
    facts.push(fact({ fact: 'asked', at: askedAt, by, to: ticket?.decider ?? decision?.awaiting, priority }));
  }
  const assumed = decision && assumption(decision, logged('assumed')[0]?.at);
  if (assumed) facts.push(assumed);
  for (const { at } of logged('delivered')) facts.push({ fact: 'delivered', at });
  if (ticket?.deferred) {
    const { by, reason, at } = ticket.deferred;
    facts.push({ fact: 'deferred', at, by, reason });
  }
  if (decision) facts.push(...outcome(decision, decisions));
  const found = own.filter(({ event }) => event === 'find' || event === 'guard_hit').length;
  return { id, decision, ticket, facts, found, logged: own.length > 0 };
}

export function within(outer: string, inner: string): boolean {
  return outer === '' || inner === outer || inner.startsWith(`${outer}/`);
}

/** True when the question or decision completes a document that is, or lies in, `path`. */
export function completes({ origin }: Pick<Decision, 'origin'>, path: string): boolean {
  return origin !== undefined && within(repoPath(path), parseOrigin(origin).file);
}

/**
 * The decisions that still hold for a file or a directory: those about a path inside it or a directory around it, those
 * that complete a document there, and those that name an area whose patterns match it or lie inside it.
 */
function covering(path: string, decisions: Decision[], areas: Area[]): Decision[] {
  const target = repoPath(path);
  const near = areas.filter(
    (area) => globs(area)(target) || area.paths.some((glob) => within(target, picomatch.scan(glob).base)),
  );
  const names = new Set(near.map((area) => area.name));
  return newestFirst(
    decisions.filter(
      (decision) =>
        decision.status !== 'superseded' &&
        ((decision.paths ?? []).map(repoPath).some((own) => within(target, own) || within(own, target)) ||
          completes(decision, target) ||
          (decision.areas ?? []).some((name) => names.has(name))),
    ),
  );
}

export interface GitContext {
  git: Git;
  /** Absolute path of the repo root. */
  root: string;
  /** Repo-relative, as in the config. */
  decisionsDir: string;
}

interface PathCommit extends Commit {
  /** Ids of the decisions whose files the commit added or changed. */
  decisions: string[];
}

export interface PathHistory {
  path: string;
  /** The decisions that cover the path, newest first. */
  decisions: Decision[];
  /** The open questions that complete a document at the path. */
  questions?: Related[];
  /** The passages of specs and ADRs that name the path; absent when the config names no documents. */
  sources?: FoundSource[];
  /** The latest commits behind the path, newest first: for a file, those behind its current lines. */
  commits: PathCommit[];
  /** The decisions those commits added or changed that do not cover the path already, newest first. */
  committed: Decision[];
  /** False outside a git repo, where only the decisions that cover the path are known. */
  git: boolean;
}

const UNCOMMITTED = /^0+$/;
const BLAME_LINE = /^([0-9a-f]{40,64}) \d+ \d+ \d+$/;

async function blamed({ git: runGit, root }: GitContext, path: string): Promise<ChangedCommit[] | undefined> {
  let output: string;
  try {
    output = await runGit(['blame', '--incremental', '--', path], root);
  } catch {
    return undefined;
  }
  const times = new Map<string, number>();
  let sha: string | undefined;
  for (const line of output.split(/\r?\n/)) {
    sha = BLAME_LINE.exec(line)?.[1] ?? sha;
    if (sha && !UNCOMMITTED.test(sha) && line.startsWith('author-time ')) times.set(sha, Number(line.slice(12)));
  }
  const newest = [...times].sort((a, b) => b[1] - a[1]).slice(0, DEFAULTS.history.commitLimit);
  if (newest.length === 0) return [];
  return log(runGit, root, ['--no-walk', '--name-only', ...newest.map(([commit]) => commit)]);
}

async function commitsBehind(context: GitContext, path: string): Promise<ChangedCommit[]> {
  const isFile = await stat(join(context.root, path)).then(
    (stats) => stats.isFile(),
    () => false,
  );
  const fromBlame = isFile ? await blamed(context, path) : undefined;
  if (fromBlame) return fromBlame;
  const pathspec = path === '' ? [] : ['--', path];
  const latest = ['-n', String(DEFAULTS.history.commitLimit), '--name-only', '--full-diff'];
  return log(context.git, context.root, [...latest, ...pathspec]);
}

function decisionsIn(files: string[], decisionsDir: string, known: Set<string>): string[] {
  const dir = repoPath(decisionsDir);
  const ids = files
    .filter((file) => within(dir, file) && file.endsWith('.md'))
    .map((file) => posix.basename(file, '.md'))
    .filter((id) => known.has(id));
  return [...new Set(ids)];
}

/**
 * Why a file or a directory is the way it is: the decisions that cover it, the latest commits behind it, and the
 * decisions those commits added or changed. Outside git, only the decisions that cover it.
 */
export async function why(
  path: string,
  decisions: Decision[],
  areas: Area[],
  context: GitContext,
): Promise<PathHistory> {
  const target = repoPath(path);
  const covered = covering(target, decisions, areas);
  const state = await repoState(context.git, context.root);
  if (state !== 'ready') {
    return { path: target, decisions: covered, commits: [], committed: [], git: state === 'unborn' };
  }
  const known = new Set(decisions.map(({ id }) => id));
  const commits = (await commitsBehind(context, target))
    .sort((a, b) => b.at.localeCompare(a.at))
    .map(({ files, ...commit }) => ({ ...commit, decisions: decisionsIn(files, context.decisionsDir, known) }));
  const shown = new Set(covered.map(({ id }) => id));
  const ids = new Set(commits.flatMap((commit) => commit.decisions).filter((id) => !shown.has(id)));
  const committed = newestFirst(decisions.filter(({ id }) => ids.has(id)));
  return { path: target, decisions: covered, commits, committed, git: true };
}

export interface DecisionCommits {
  /** The commits that added, changed or moved the file of the decision, oldest first. */
  wrote: Commit[];
  /** The latest commits after it was added that changed the paths it is about, newest first. */
  builtOn: Commit[];
}

const withoutFiles = ({ files: _files, ...commit }: ChangedCommit): Commit => commit;

function commitsWithIdLine(decision: Decision, { git: runGit, root, decisionsDir }: GitContext) {
  const pickaxe = ['--name-only', '--pickaxe-regex', `-Sid: ${decision.id}[[:space:]]*$`];
  return log(runGit, root, [...pickaxe, ...decisionsPathspec(decisionsDir)]);
}

function filesNamedFor(decision: Decision, commits: ChangedCommit[]): string[] {
  const named = [...commits.flatMap(({ files }) => files), ...(decision.file ? [repoPath(decision.file)] : [])];
  return [...new Set(named.filter((file) => posix.basename(file) === `${decision.id}.md`))];
}

async function wroteCommits(decision: Decision, context: GitContext): Promise<Commit[]> {
  const moves = await commitsWithIdLine(decision, context);
  const files = filesNamedFor(decision, moves);
  const changes = files.length === 0 ? [] : await log(context.git, context.root, ['--', ...files]);
  const bySha = new Map([...moves, ...changes].map((commit) => [commit.sha, withoutFiles(commit)]));
  return [...bySha.values()].sort((a, b) => a.at.localeCompare(b.at));
}

/** The commits behind one decision, or undefined outside git. */
export async function commitsOf(decision: Decision, context: GitContext): Promise<DecisionCommits | undefined> {
  const { git: runGit, root } = context;
  const state = await repoState(runGit, root);
  if (state !== 'ready') return state === 'outside' ? undefined : { wrote: [], builtOn: [] };
  const wrote = await wroteCommits(decision, context);
  const paths = (decision.paths ?? []).map(repoPath);
  if (wrote.length === 0 || paths.length === 0) return { wrote, builtOn: [] };
  const later = ['-n', String(DEFAULTS.history.commitLimit), `${wrote[0]!.sha}..HEAD`, '--', ...paths];
  return { wrote, builtOn: (await log(runGit, root, later)).map(withoutFiles) };
}

export interface BranchChanges {
  /** The commit where HEAD branched off the base. */
  start: string;
  /** Decisions whose files the branch added, newest first. */
  added: Decision[];
  /** Decisions whose files the branch changed or moved, newest first. */
  changed: Decision[];
  /** Repo-relative paths of the archive files the branch changed: decisions compacted, not decided. */
  archives: string[];
}

async function isShallow(runGit: Git, root: string): Promise<boolean> {
  const shallow = await runGit(['rev-parse', '--is-shallow-repository'], root).catch(() => '');
  return shallow.trim() === 'true';
}

async function baseProblem(runGit: Git, root: string, base: string): Promise<NotMyCallError> {
  if (await isShallow(runGit, root)) {
    return new NotMyCallError(text('history.base_shallow', { base }), text('history.base_shallow_fix'));
  }
  const known = await runGit(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], root).then(
    () => true,
    () => false,
  );
  return new NotMyCallError(text(known ? 'history.base_unrelated' : 'history.base_unknown', { base }));
}

/**
 * The decisions a branch added or changed since it left the base, the set a pull request shows. Names come from git
 * and records from the working tree, which the caller reads.
 */
export async function branchChanges(
  base: string,
  decisions: Decision[],
  context: GitContext,
): Promise<BranchChanges> {
  const { git: runGit, root } = context;
  if ((await repoState(runGit, root)) === 'outside') {
    throw new NotMyCallError(text('history.base_outside_git', { base }));
  }
  if (base.startsWith('-')) throw new NotMyCallError(text('history.base_unknown', { base }));
  let start: string;
  try {
    start = (await runGit(['merge-base', base, 'HEAD'], root)).trim();
  } catch {
    throw await baseProblem(runGit, root, base);
  }
  const archive = archiveFolder(context.decisionsDir);
  const pathspec = decisionsPathspec(context.decisionsDir);
  const diff = ['diff', '--name-status', '-z', '--no-renames', start, 'HEAD', ...pathspec];
  const fields = (await runGit(diff, root)).split('\0');
  const archives: string[] = [];
  const touched: { status: string; id: string }[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [status, file] = [fields[i]!, fields[i + 1]!];
    if (within(archive, file)) {
      if (status !== 'D') archives.push(file);
    } else if (file.endsWith('.md')) {
      touched.push({ status, id: posix.basename(file, '.md') });
    }
  }
  const removed = new Set(touched.filter(({ status }) => status === 'D').map(({ id }) => id));
  const byId = new Map(decisions.map((decision) => [decision.id, decision]));
  const added: Decision[] = [];
  const changed: Decision[] = [];
  for (const { status, id } of touched) {
    const decision = byId.get(id);
    if (decision === undefined || status === 'D') continue;
    (status === 'A' && !removed.has(id) ? added : changed).push(decision);
  }
  return { start, added: newestFirst(added), changed: newestFirst(changed), archives };
}

export const DECISION_CHANGES = ['added', 'decided', 'overturned', 'superseded', 'changed', 'removed'] as const;

type DecisionChange = (typeof DECISION_CHANGES)[number];

export interface RefRange {
  from: string;
  /** Undefined compares with the working tree, as git diff does with one ref. */
  to?: string;
  fromMergeBase: boolean;
}

export function parseRange(spec: string): RefRange {
  const dots = /\.{2,3}/.exec(spec);
  if (dots === null) return { from: spec, fromMergeBase: false };
  const from = spec.slice(0, dots.index) || 'HEAD';
  const to = spec.slice(dots.index + dots[0].length) || 'HEAD';
  return { from, to, fromMergeBase: dots[0].length === 3 };
}

export interface ChangedDecision {
  change: DecisionChange;
  /** As the newer side has it, or as the older side had it when it was removed. */
  decision: Decision;
}

interface MovedDecision {
  id: string;
  fromFile: string;
  toFile: string;
}

export interface DecisionDiff {
  fromCommit: Commit;
  /** Undefined for the working tree. */
  toCommit?: Commit;
  changes: ChangedDecision[];
  moved: MovedDecision[];
}

const names = (output: string) => output.split('\0').filter(Boolean);

async function commitAt(runGit: Git, root: string, ref: string): Promise<Commit> {
  const unknown = new NotMyCallError(text('history.base_unknown', { base: ref }));
  if (ref.startsWith('-')) throw unknown;
  const [found] = await log(runGit, root, ['-1', `${ref}^{commit}`, '--']).catch(() => []);
  if (found === undefined) throw unknown;
  return withoutFiles(found);
}

async function branchPoint(runGit: Git, root: string, labels: { from: string; to: string }, from: Commit, to: Commit) {
  try {
    return await commitAt(runGit, root, (await runGit(['merge-base', from.sha, to.sha], root)).trim());
  } catch {
    if (await isShallow(runGit, root)) {
      throw new NotMyCallError(text('history.range_shallow', labels), text('history.base_shallow_fix'));
    }
    throw new NotMyCallError(text('history.range_unrelated', labels));
  }
}

const archiveFolder = (decisionsDir: string) => posix.join(repoPath(decisionsDir), DEFAULTS.compact.archiveDir);

export function isArchive(file: string, decisionsDir: string): boolean {
  return posix.dirname(file) === archiveFolder(decisionsDir) && /^\d{4}\.md$/.test(posix.basename(file));
}

async function changedFiles({ git: runGit, root, decisionsDir }: GitContext, from: string, to: string | undefined) {
  const dir = decisionsPathspec(decisionsDir);
  const diff = ['diff', '--name-only', '-z', '--no-renames', from, ...(to ? [to] : []), ...dir];
  const others = ['ls-files', '-z', '--others', '--exclude-standard', ...dir];
  const tracked = names(await runGit(diff, root));
  const untracked = to ? [] : names(await runGit(others, root));
  return [...new Set([...tracked, ...untracked])].filter((file) => file.endsWith('.md'));
}

async function content({ git: runGit, root }: GitContext, file: string, commit: Commit | undefined) {
  if (commit !== undefined) {
    const markdown = await runGit(['cat-file', 'blob', `${commit.sha}:${file}`], root);
    return { markdown, modified: new Date(commit.at) };
  }
  const path = join(root, ...file.split('/'));
  return { markdown: await readFile(path, 'utf8'), modified: (await stat(path)).mtime };
}

function ownFilesFirst(files: string[], dir: string): string[] {
  const archived = (file: string) => Number(isArchive(file, dir));
  return [...files].sort((a, b) => archived(a) - archived(b) || (a < b ? -1 : 1));
}

function recordsOf(file: string, dir: string, { markdown, modified }: { markdown: string; modified: Date }) {
  return (isArchive(file, dir) ? recordsOfArchive : recordsOfFile)(markdown, file, modified);
}

async function recordsIn(context: GitContext, commit: Commit | undefined, files: string[]) {
  const dir = repoPath(context.decisionsDir);
  const found = new Map<string, DecisionRecord>();
  for (const file of ownFilesFirst(files, dir)) {
    const read = await content(context, file, commit).catch(() => undefined);
    if (read === undefined) continue;
    for (const record of recordsOf(file, dir, read)) {
      if (!found.has(record.decision.id)) found.set(record.decision.id, record);
    }
  }
  return found;
}

function changeOf(before: DecisionRecord | undefined, after: DecisionRecord | undefined) {
  if (after === undefined) return 'removed';
  if (before === undefined) return 'added';
  const [old, now] = [before.decision, after.decision];
  if (now.status === 'superseded' && old.status !== 'superseded') return 'superseded';
  if (now.status === 'decided' && old.status === 'assumed') return now.overturned ? 'overturned' : 'decided';
  const id = now.id;
  if (!isDeepStrictEqual({ ...before.frontmatter, id }, { ...after.frontmatter, id })) return 'changed';
  return old.file === now.file ? undefined : 'moved';
}

export async function decisionsBetween(range: RefRange, context: GitContext): Promise<DecisionDiff> {
  const { git: runGit, root } = context;
  if ((await repoState(runGit, root)) === 'outside') {
    throw new NotMyCallError(text('history.ref_outside_git', { ref: range.from }));
  }
  const toCommit = range.to === undefined ? undefined : await commitAt(runGit, root, range.to);
  let fromCommit = await commitAt(runGit, root, range.from);
  if (range.fromMergeBase && range.to !== undefined && toCommit !== undefined) {
    fromCommit = await branchPoint(runGit, root, { from: range.from, to: range.to }, fromCommit, toCommit);
  }
  const files = await changedFiles(context, fromCommit.sha, toCommit?.sha);
  const before = await recordsIn(context, fromCommit, files);
  const after = await recordsIn(context, toCommit, files);
  const changes: ChangedDecision[] = [];
  const moved: MovedDecision[] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const [old, now] = [before.get(id), after.get(id)];
    const change = changeOf(old, now);
    if (change === 'moved') moved.push({ id, fromFile: old!.decision.file!, toFile: now!.decision.file! });
    else if (change !== undefined) changes.push({ change, decision: (now ?? old)!.decision });
  }
  const rank = ({ change }: ChangedDecision) => DECISION_CHANGES.indexOf(change);
  const order = (a: ChangedDecision, b: ChangedDecision) =>
    rank(a) - rank(b) || at(b.decision) - at(a.decision) || a.decision.id.localeCompare(b.decision.id);
  changes.sort(order);
  return { fromCommit, toCommit, changes, moved: moved.sort((a, b) => a.id.localeCompare(b.id)) };
}

export interface DecisionAt {
  decision: Decision;
  commit: Commit;
  markdown?: string;
}

export async function decisionAt(id: string, ref: string, context: GitContext): Promise<DecisionAt | undefined> {
  const { git: runGit, root } = context;
  if ((await repoState(runGit, root)) === 'outside') throw new NotMyCallError(text('history.ref_outside_git', { ref }));
  const commit = await commitAt(runGit, root, ref);
  const dir = repoPath(context.decisionsDir);
  const listing = ['ls-tree', '-r', '-z', '--name-only', commit.sha, ...decisionsPathspec(dir)];
  const files = names(await runGit(listing, root));
  const candidates = files.filter((file) => posix.basename(file) === `${id}.md` || isArchive(file, dir));
  for (const file of ownFilesFirst(candidates, dir)) {
    const read = await content(context, file, commit);
    const found = recordsOf(file, dir, read).find(({ decision }) => decision.id === id);
    if (found === undefined) continue;
    return { decision: found.decision, commit, ...(isArchive(file, dir) ? {} : { markdown: read.markdown }) };
  }
  return undefined;
}

export function supersedeChain(id: string, decisions: Decision[]): Decision[] {
  const byId = new Map(decisions.map((decision) => [decision.id, decision]));
  const start = byId.get(id);
  if (start === undefined) return [];
  const newer = (decision: Decision) =>
    decision.supersededBy ?? decisions.find(({ supersedes }) => supersedes === decision.id)?.id;
  const older = (decision: Decision) =>
    decision.supersedes ?? decisions.find(({ supersededBy }) => supersededBy === decision.id)?.id;
  const chain = [start];
  const seen = new Set([id]);
  const follow = (step: (decision: Decision) => string | undefined, add: (decision: Decision) => void) => {
    for (let next = byId.get(step(start) ?? ''); next && !seen.has(next.id); next = byId.get(step(next) ?? '')) {
      seen.add(next.id);
      add(next);
    }
  };
  follow(newer, (decision) => chain.unshift(decision));
  follow(older, (decision) => chain.push(decision));
  return chain;
}

export interface ChainLink {
  decision: Decision;
  recordedIn?: Commit;
}

export async function chainCommits(chain: Decision[], context: GitContext): Promise<ChainLink[]> {
  if ((await repoState(context.git, context.root)) !== 'ready') return chain.map((decision) => ({ decision }));
  const links: ChainLink[] = [];
  for (const decision of chain) {
    const [recordedIn] = await wroteCommits(decision, context);
    links.push(recordedIn ? { decision, recordedIn } : { decision });
  }
  return links;
}

const AGENT_VIAS: readonly string[] = ['agent', 'agent-decider', 'source'];

interface WaitingQuestion {
  id: string;
  question: string;
  /** Person key. */
  awaiting: string;
  /** ISO 8601. */
  askedAt: string;
  priority?: Priority;
}

export interface DecisionSummary {
  /** Decisions a person made. */
  decidedByPeople: number;
  /** Decisions an agent made: assumptions nobody has confirmed, and later the answers of agent deciders and sources. */
  decidedByAgents: number;
  /** Assumptions a person has since answered, and how many of those answers overturned the assumption. */
  assumptionsAnswered: number;
  overturned: number;
  /** Questions that still wait on a person: open tickets, and assumptions that name whom they await. */
  waiting: number;
  /** The questions that have waited longest, oldest first. */
  oldestWaiting: WaitingQuestion[];
  /** Everyone with a question waiting, most first. */
  waitingBy: { person: string; count: number }[];
}

export function summary(decisions: Decision[], tickets: Ticket[]): DecisionSummary {
  const byAgents = decisions.filter(({ via }) => AGENT_VIAS.includes(via)).length;
  const answered = decisions.filter(({ status, overturned }) => status !== 'assumed' && overturned !== undefined);
  const asked = new Set(tickets.map(({ id }) => id));
  const waiting: WaitingQuestion[] = [
    ...tickets.map(({ id, question, decider, askedAt, priority }) => ({
      id,
      question,
      awaiting: decider,
      askedAt,
      priority,
    })),
    ...decisions.flatMap(({ id, status, question, awaiting, askedAt, decidedAt, priority }) =>
      status === 'assumed' && awaiting !== undefined && !asked.has(id)
        ? [{ id, question, awaiting, askedAt: askedAt ?? decidedAt, priority }]
        : [],
    ),
  ];
  const since = ({ askedAt }: WaitingQuestion) => Date.parse(askedAt) || 0;
  const oldest = [...waiting].sort((a, b) => since(a) - since(b) || a.id.localeCompare(b.id));
  const counts = new Map<string, number>();
  for (const { awaiting } of waiting) counts.set(awaiting, (counts.get(awaiting) ?? 0) + 1);
  return {
    decidedByPeople: decisions.length - byAgents,
    decidedByAgents: byAgents,
    assumptionsAnswered: answered.length,
    overturned: answered.filter(({ overturned }) => overturned).length,
    waiting: waiting.length,
    oldestWaiting: oldest.slice(0, DEFAULTS.history.waitingLimit),
    waitingBy: [...counts]
      .map(([person, count]) => ({ person, count }))
      .sort((a, b) => b.count - a.count || a.person.localeCompare(b.person)),
  };
}
