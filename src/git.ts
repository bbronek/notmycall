import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DEFAULTS } from './defaults.js';

const run = promisify(execFile);

/** Resolves to what git prints, and rejects when git fails or takes longer than `timeoutMs`. */
export type Git = (args: readonly string[], cwd: string, timeoutMs?: number) => Promise<string>;

export const git: Git = async (args, cwd, timeout = 0) => {
  const options = { cwd, encoding: 'utf8', maxBuffer: DEFAULTS.history.gitOutputBytes, timeout } as const;
  const { stdout } = await run('git', ['-c', 'core.quotePath=false', '--literal-pathspecs', ...args], options);
  return stdout;
};

export interface Commit {
  sha: string;
  /** ISO 8601, when the author made it. */
  at: string;
  author: string;
  subject: string;
}

export interface ChangedCommit extends Commit {
  /** Repo-relative POSIX paths, when the log was asked for names. */
  files: string[];
}

const RECORD = '\x1e';
const FIELD = '\x1f';

export async function log(runGit: Git, cwd: string, args: readonly string[]): Promise<ChangedCommit[]> {
  const format = `--format=${RECORD}%H${FIELD}%at${FIELD}%an${FIELD}%s`;
  const output = await runGit(['log', '--no-renames', '-z', format, ...args], cwd);
  return output
    .split(RECORD)
    .slice(1)
    .map((record) => {
      const [header = '', ...names] = record.split('\0');
      const [sha = '', time = '0', author = '', subject = ''] = header.split(FIELD);
      const files = names.map((name) => name.replace(/^\n/, '')).filter(Boolean);
      return { sha, at: new Date(Number(time) * 1000).toISOString(), author, subject, files };
    });
}

/** "outside" when the folder is in no git repo or git cannot run, "unborn" before the first commit. */
export async function repoState(runGit: Git, cwd: string): Promise<'outside' | 'unborn' | 'ready'> {
  const inside = await runGit(['rev-parse', '--is-inside-work-tree'], cwd).catch(() => '');
  if (inside.trim() !== 'true') return 'outside';
  try {
    await runGit(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], cwd);
    return 'ready';
  } catch {
    return 'unborn';
  }
}
