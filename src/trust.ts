import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { PACKAGE } from './names.js';
import { isInside, writeAtomic } from './state.js';
import type { Config } from './types.js';
import { isObject, posixPath } from './values.js';

interface Command {
  name: string;
  agent: string;
  run: string[];
}

/** A command as it is now, with the repo files it names. An approval holds only while its hash stays the same. */
export interface TrustEntry extends Command {
  files: string[];
  hash: string;
}

const PATH_SEPARATORS = /[\s'"`=:;,|&()<>]+/;

type TrustState = 'trusted' | 'changed' | 'new';

interface Approval {
  name: string;
  hash: string;
}

/** The file with the approvals of every repo, outside all of them, so that nothing a repo holds can approve itself. */
export function trustFile(): string {
  const windows = process.platform === 'win32';
  const set = windows ? process.env.APPDATA : process.env.XDG_CONFIG_HOME;
  const standard = windows ? join(homedir(), 'AppData', 'Roaming') : join(homedir(), '.config');
  return join(set !== undefined && isAbsolute(set) ? set : standard, PACKAGE, 'trust.json');
}

function commands(config: Config): Command[] {
  return Object.entries(config.agents ?? {}).flatMap(([agent, { run }]) =>
    run === undefined ? [] : [{ name: `agents.${agent}.run`, agent, run }],
  );
}

const sha256 = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');

async function namedFiles(run: string[], root: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const name of run.flatMap((arg) => [arg, ...arg.split(PATH_SEPARATORS)])) {
    const path = resolve(root, name);
    if (!isInside(root, path)) continue;
    const content = await readFile(path).catch(() => undefined);
    if (content !== undefined) found.set(posixPath(relative(root, path)), sha256(content));
  }
  return found;
}

/** Every entry of `config` that needs approval, in the order of the file. */
export async function trustEntries(config: Config, root: string): Promise<TrustEntry[]> {
  const entries = commands(config).map(async (command) => {
    const files = await namedFiles(command.run, root);
    const hash = sha256(JSON.stringify([command.name, command.run, [...files]]));
    return { ...command, files: [...files.keys()], hash };
  });
  return Promise.all(entries);
}

async function approvedRepos(): Promise<Record<string, unknown>> {
  try {
    const repos: unknown = JSON.parse(await readFile(trustFile(), 'utf8'));
    return isObject(repos) ? repos : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return {};
    throw error;
  }
}

async function approvals(root: string): Promise<Approval[]> {
  const approved = (await approvedRepos())[await realpath(root)];
  if (!Array.isArray(approved)) return [];
  return approved.filter(
    (approval: Partial<Approval> | null): approval is Approval =>
      typeof approval?.name === 'string' && typeof approval.hash === 'string',
  );
}

/** Each entry of `config` with whether a person approved it as it is, approved an earlier version, or never did. */
export async function trustStatus(config: Config, root: string): Promise<Array<TrustEntry & { state: TrustState }>> {
  const approved = new Map((await approvals(root)).map((approval) => [approval.name, approval.hash]));
  return (await trustEntries(config, root)).map((entry) => {
    const earlier = approved.get(entry.name);
    let state: TrustState = 'new';
    if (earlier !== undefined) state = earlier === entry.hash ? 'trusted' : 'changed';
    return { ...entry, state };
  });
}

/**
 * True when a person approved every entry of `config` as it is now on this machine, or only those of `agent` when it
 * is given. An agent that answers from its own session has nothing to approve.
 */
export async function isTrusted(config: Config, root: string, agent?: string): Promise<boolean> {
  const status = await trustStatus(config, root);
  return status.every((entry) => entry.state === 'trusted' || (agent !== undefined && entry.agent !== agent));
}

/**
 * Approves exactly `entries`, as they were read, for the repo at `root` only. Approvals of its other entries are
 * dropped, so going back to them asks a person again.
 */
export async function trust(entries: TrustEntry[], root: string): Promise<void> {
  const approved: Approval[] = entries.map(({ name, hash }) => ({ name, hash }));
  const repos = { ...(await approvedRepos()), [await realpath(root)]: approved };
  await writeAtomic(trustFile(), `${JSON.stringify(repos, null, 2)}\n`);
}
