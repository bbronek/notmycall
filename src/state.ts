import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, renameSync } from 'node:fs';
import { appendFile, chmod, link, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { repoRoot } from './config.js';
import { DEFAULTS } from './defaults.js';
import { STATE_DIR } from './names.js';
import { text } from './texts.js';
import { NotMyCallError, PRIORITIES, type Priority, type Related, type Ticket } from './types.js';

const run = promisify(execFile);

const BRIEFLY_LOCKED = new Set(['EACCES', 'EBUSY', 'EPERM']);

/** Windows briefly refuses to delete a file that another program holds open, and Node then tries again. */
export const REMOVE = { force: true, maxRetries: DEFAULTS.files.removeRetries };

export const PRIVATE_DIR = { recursive: true, mode: 0o700 };

function retryRename(error: unknown, attempt: number): boolean {
  return attempt < DEFAULTS.files.renameAttempts && BRIEFLY_LOCKED.has((error as NodeJS.ErrnoException).code ?? '');
}

/** Windows refuses to replace a file that another program, such as a virus scanner, briefly holds open. */
export function renameOver(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (!retryRename(error, attempt)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, DEFAULTS.files.renameRetryMs);
    }
  }
}

function realPath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

export function isInside(root: string, path: string): boolean {
  const from = relative(root, path);
  return !isAbsolute(from) && from.split(sep)[0] !== '..';
}

/** Throws when a link takes `path`, or the folder it would be created in, out of `root`. */
export function refuseLinkOut(root: string, path: string): void {
  let existing = path;
  while (lstatSync(existing, { throwIfNoEntry: false }) === undefined) existing = dirname(existing);
  const real = realPath(existing);
  if (real !== undefined && isInside(realpathSync.native(root), real)) return;
  throw new NotMyCallError(text('error.link_out', { path, root }));
}

/**
 * The state directory of the clone that holds `cwd`, shared by all its worktrees; `.notmycall` outside git. Inside a
 * repo where git cannot run, it throws rather than leave the state in the working tree. It also throws when a link in
 * it leads elsewhere, since an archive can bring such a directory along.
 */
export async function stateDir(cwd: string): Promise<string> {
  const dir = await findStateDir(cwd);
  if (!existsSync(dirname(dir))) return dir;
  refuseLinkOut(dirname(dir), dir);
  await chmod(dir, PRIVATE_DIR.mode).catch(() => undefined);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) if (entry.isSymbolicLink()) refuseLinkOut(dir, join(dir, entry.name));
  return dir;
}

async function findStateDir(cwd: string): Promise<string> {
  try {
    const { stdout } = await run('git', ['rev-parse', '--git-common-dir'], { cwd });
    return join(resolve(cwd, stdout.trim()), STATE_DIR);
  } catch (error) {
    const root = await repoRoot(cwd);
    if (!existsSync(join(root, '.git'))) return join(cwd, `.${STATE_DIR}`);
    const reason = ((error as { stderr?: string }).stderr || (error as Error).message).trim();
    throw new NotMyCallError(text('error.git_failed', { root, reason }), text('next.refused_git'));
  }
}

export async function writeAtomic(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), PRIVATE_DIR);
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, content);
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(temporary, file);
      return;
    } catch (error) {
      if (!retryRename(error, attempt)) throw error;
      await sleep(DEFAULTS.files.renameRetryMs);
    }
  }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function json(ticket: Ticket): string {
  return `${JSON.stringify(ticket, null, 2)}\n`;
}

function parseTicket(content: string): Ticket | undefined {
  try {
    const ticket: unknown = JSON.parse(content);
    const { id, askedAt } = (ticket ?? {}) as Partial<Ticket>;
    return typeof id === 'string' && typeof askedAt === 'string' ? (ticket as Ticket) : undefined;
  } catch {
    return undefined;
  }
}

async function createOnce(file: string, content: string): Promise<boolean> {
  try {
    await writeFile(file, content, { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

export class TicketStore {
  private readonly dir: string;

  constructor(stateDir: string) {
    this.dir = join(stateDir, 'tickets');
  }

  /** Open tickets, oldest first. A file that holds no ticket is left out, so it cannot stop the others. */
  async list(): Promise<Ticket[]> {
    let files: string[];
    try {
      files = await readdir(this.dir);
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    const ids = files.filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -'.json'.length));
    const contents = await Promise.all(ids.map((id) => this.read(id)));
    const tickets = contents.flatMap((content) => (content === undefined ? [] : (parseTicket(content) ?? [])));
    return tickets.sort((a, b) => a.askedAt.localeCompare(b.askedAt) || a.id.localeCompare(b.id));
  }

  /** Throws a NotMyCallError that names the file when it holds no ticket. */
  async get(id: string): Promise<Ticket | undefined> {
    const content = await this.read(id);
    if (content === undefined) return undefined;
    const ticket = parseTicket(content);
    if (ticket === undefined) throw new NotMyCallError(text('error.ticket_unreadable', { file: this.file(id) }));
    return ticket;
  }

  private async read(id: string): Promise<string | undefined> {
    try {
      return await readFile(this.file(id), 'utf8');
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  async save(ticket: Ticket): Promise<void> {
    await writeAtomic(this.file(ticket.id), json(ticket));
  }

  async create(ticket: Ticket): Promise<boolean> {
    const file = this.file(ticket.id);
    const temporary = `${file}.${randomUUID()}.tmp`;
    await mkdir(this.dir, PRIVATE_DIR);
    await writeFile(temporary, json(ticket));
    try {
      await link(temporary, file);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error;
    } finally {
      await rm(temporary, REMOVE);
    }
  }

  async remove(id: string): Promise<void> {
    await rm(this.file(id), REMOVE);
    await this.releaseDelivery(id);
  }

  /** True for the one process that may deliver the question now. */
  async claimDelivery(id: string, now: Date): Promise<boolean> {
    const file = this.file(id, 'delivery');
    await mkdir(this.dir, PRIVATE_DIR);
    if (await createOnce(file, now.toISOString())) return true;
    const claimedAt = Date.parse(await readFile(file, 'utf8').catch(() => ''));
    const stale = now.getTime() - claimedAt >= DEFAULTS.files.claimStaleMs;
    if (!stale) return false;
    const abandoned = `${file}.${randomUUID()}.tmp`;
    try {
      await rename(file, abandoned);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    await rm(abandoned, REMOVE);
    return createOnce(file, now.toISOString());
  }

  async releaseDelivery(id: string): Promise<void> {
    await rm(this.file(id, 'delivery'), REMOVE);
  }

  private file(id: string, extension = 'json'): string {
    return join(this.dir, `${id}.${extension}`);
  }
}

const EVENT_NAMES = [
  'find',
  'ask',
  'guard_hit',
  'assumed',
  'delivered',
  'answered',
  'recorded',
  'agent_asked',
  'agent_answered',
  'handed_over',
  'confirmed',
  'overturned',
  'agent_late',
  'loop_refused',
] as const;

type EventName = (typeof EVENT_NAMES)[number];

const HAND_OVER_CAUSES = ['unsure', 'escalate', 'slow', 'failed', 'invalid', 'cap'] as const;

/** Why a question left an agent decider for its owner. */
export type HandOverCause = (typeof HAND_OVER_CAUSES)[number];

const MATCH_STATES: ReadonlyArray<Related['state']> = ['open', 'assumed', 'decided', 'superseded'];

export interface LogEvent {
  /** ISO 8601. */
  at: string;
  event: EventName;
  id?: string;
  priority?: Priority;
  askedBy?: string;
  decider?: string;
  cause?: HandOverCause;
  /** The agent decider whose answer the event is about. */
  assumedBy?: string;
  matchState?: Related['state'];
  matchAskedBy?: string;
}

export async function appendEvent(dir: string, event: LogEvent): Promise<void> {
  const line = {
    at: event.at,
    event: event.event,
    id: event.id,
    priority: event.priority,
    asked_by: event.askedBy,
    decider: event.decider,
    cause: event.cause,
    assumed_by: event.assumedBy,
    match_state: event.matchState,
    match_asked_by: event.matchAskedBy,
  };
  await mkdir(dir, PRIVATE_DIR);
  await appendFile(join(dir, 'events.jsonl'), `${JSON.stringify(line)}\n`);
}

function parseEvent(line: string): LogEvent | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const fields = value as Record<string, unknown>;
  const { at, event, id, priority, asked_by: askedBy, decider, assumed_by: assumedBy } = fields;
  const name = EVENT_NAMES.find((candidate) => candidate === event);
  const level = PRIORITIES.find((candidate) => candidate === priority);
  const cause = HAND_OVER_CAUSES.find((candidate) => candidate === fields.cause);
  const matchAskedBy = fields.match_asked_by;
  const matchState = MATCH_STATES.find((candidate) => candidate === fields.match_state);
  if (typeof at !== 'string' || name === undefined) return undefined;
  return {
    at,
    event: name,
    ...(typeof id === 'string' ? { id } : {}),
    ...(level === undefined ? {} : { priority: level }),
    ...(typeof askedBy === 'string' ? { askedBy } : {}),
    ...(typeof decider === 'string' ? { decider } : {}),
    ...(cause === undefined ? {} : { cause }),
    ...(typeof assumedBy === 'string' ? { assumedBy } : {}),
    ...(matchState === undefined ? {} : { matchState }),
    ...(typeof matchAskedBy === 'string' ? { matchAskedBy } : {}),
  };
}

/**
 * The event log of this clone, oldest first. A line that holds no event this version knows is skipped, so a damaged
 * line costs only itself.
 */
export async function readEvents(dir: string): Promise<LogEvent[]> {
  let content: string;
  try {
    content = await readFile(join(dir, 'events.jsonl'), 'utf8');
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  return content.split(/\r?\n/).flatMap((line) => parseEvent(line) ?? []);
}

/**
 * True when no sync started within `throttleMs` before `now`; the caller that gets true starts the next interval. A
 * last sync that lies after `now`, as after the clock was set back, counts as none.
 */
export async function syncDue(dir: string, now: Date, throttleMs: number): Promise<boolean> {
  const file = join(dir, 'last-sync');
  try {
    const since = now.getTime() - new Date((await readFile(file, 'utf8')).trim()).getTime();
    if (since >= 0 && since < throttleMs) return false;
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  await writeAtomic(file, `${now.toISOString()}\n`);
  return true;
}
