import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stateDir } from '../../src/state.js';
import { text } from '../../src/texts.js';
import { writeLocalAnswer } from '../../src/transports/local.js';
import { decisionFile, isolateFromGit } from '../engine/repo.js';
import { buildPackage, cliRepo } from './binary.js';

isolateFromGit();

const team = `version: 1

people:
  priya:
    role: product
  alex:
    role: tech-lead

roles:
  product: [scope]
  tech-lead: [architecture]

default: priya
`;

const cacheExpiry = [
  'ask',
  'Should the product cache expire after one hour?',
  '--title',
  'cache expiry',
  '--option',
  'One hour',
  '--option',
  'One day',
  '--kind',
  'scope',
];

const guestCheckout = [
  'ask',
  'Should guests check out without an account?',
  '--title',
  'guest checkout',
  '--option',
  'Yes, email only',
  '--option',
  'No, account required',
  '--kind',
  'scope',
];

function readUntil(child: ChildProcess, ending: string): Promise<string> {
  let output = '';
  return new Promise((resolve, reject) => {
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
      if (output.endsWith(ending)) resolve(output);
    });
    child.on('exit', () => reject(new Error(`Exited before printing ${JSON.stringify(ending)}: ${output}`)));
  });
}

describe('notmycall sync', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args);

  function ask(...args: string[]): string {
    const { stdout } = notmycall(...args);
    const id = /check (\S+)\.$/m.exec(stdout)?.[1];
    if (id === undefined) throw new Error(`No question id in: ${stdout}`);
    return id;
  }

  async function answerInInbox(id: string, by: string, option: number): Promise<void> {
    await writeLocalAnswer(await stateDir(repo.root), id, { option, by, at: new Date().toISOString(), via: 'cli' });
  }

  it('prints one line for each answer it records', async () => {
    repo = cliRepo(team);
    const cache = ask(...cacheExpiry);
    await answerInInbox(cache, 'priya', 1);

    expect(notmycall('sync')).toEqual({
      status: 0,
      stdout: `Recorded ${decisionFile(cache)}   decided by priya\n`,
      stderr: '',
    });
    expect(notmycall('sync').stdout).toBe(`${text('cli.sync_nothing')}\n`);
  });

  it('syncs at once with --watch and keeps running until it is stopped', async () => {
    repo = cliRepo(team);
    const cache = ask(...cacheExpiry);
    await answerInInbox(cache, 'priya', 1);
    const recorded = `Recorded ${decisionFile(cache)}   decided by priya\n`;

    const watching = binary.start(repo.root, ['sync', '--watch']);
    try {
      expect(await readUntil(watching, recorded)).toBe(`${text('cli.sync_watching')}\n${recorded}`);
      expect(watching.exitCode).toBeNull();
    } finally {
      if (watching.exitCode === null) {
        const exited = once(watching, 'exit');
        watching.kill();
        await exited;
      }
    }
  });

  it('commits each decision the sync records on its own with --commit, and leaves staged changes staged', async () => {
    repo = cliRepo(team);
    repo.commit('chore: start');
    repo.write('notes.txt', 'unrelated\n');
    repo.git('add', 'notes.txt');
    const cache = ask(...cacheExpiry);
    const checkout = ask(...guestCheckout);
    await answerInInbox(cache, 'priya', 1);
    await answerInInbox(checkout, 'priya', 0);

    expect(notmycall('sync', '--commit')).toEqual({
      status: 0,
      stdout:
        `Recorded ${decisionFile(cache)}   decided by priya\n` +
        `Recorded ${decisionFile(checkout)}   decided by priya\n` +
        `Committed ${decisionFile(cache)}\n` +
        `Committed ${decisionFile(checkout)}\n`,
      stderr: '',
    });
    expect(repo.git('log', '--format=%s').trim().split('\n')).toEqual([
      `docs(decisions): record ${checkout}`,
      `docs(decisions): record ${cache}`,
      'chore: start',
    ]);
    expect(repo.git('show', '--name-only', '--format=', 'HEAD').trim()).toBe(decisionFile(checkout));
    expect(repo.git('show', '--name-only', '--format=', 'HEAD~1').trim()).toBe(decisionFile(cache));
    expect(repo.git('diff', '--cached', '--name-only').trim()).toBe('notes.txt');
  });

  it('commits the decision an answer replaced together with the one that replaces it', async () => {
    repo = cliRepo(team);
    const old = ask(...cacheExpiry);
    await answerInInbox(old, 'priya', 0);
    notmycall('sync');
    repo.commit('chore: start');
    const reopening = ['ask', 'Should the cache expire after a week?', '--title', 'cache expiry again'];
    const next = ask(...reopening, '--supersedes', old, '--confirm-new');
    await writeLocalAnswer(await stateDir(repo.root), next, {
      text: 'One week',
      by: 'priya',
      at: new Date().toISOString(),
      via: 'cli',
    });

    expect(notmycall('sync', '--commit')).toMatchObject({ status: 0, stderr: '' });

    const committed = repo.git('show', '--name-only', '--format=', 'HEAD').trim().split('\n');
    expect(committed.sort()).toEqual([decisionFile(old), decisionFile(next)].sort());
    expect(repo.git('status', '--porcelain')).toBe('');
  });

  it('leaves a decision whose question another worktree asked for that worktree to commit', async () => {
    repo = cliRepo(team);
    repo.commit('chore: start');
    repo.git('worktree', 'add', '--quiet', '--detach', 'asking');
    const { stdout } = binary.run(join(repo.root, 'asking'), cacheExpiry);
    const cache = /check (\S+)\.$/m.exec(stdout)![1]!;
    await answerInInbox(cache, 'priya', 1);

    expect(notmycall('sync', '--commit')).toEqual({
      status: 0,
      stdout: `Recorded ${decisionFile(cache)}   decided by priya\n`,
      stderr: '',
    });
    expect(repo.git('log', '--format=%s').trim()).toBe('chore: start');
  });

  it('stops with the reason when git cannot commit a decision', async () => {
    repo = cliRepo(team);
    repo.write('.gitignore', 'decisions/\n');
    const cache = ask(...cacheExpiry);
    await answerInInbox(cache, 'priya', 1);

    const { status, stdout, stderr } = notmycall('sync', '--commit');
    expect(status).toBe(1);
    expect(stdout).toBe(`Recorded ${decisionFile(cache)}   decided by priya\n`);
    const file = decisionFile(cache).replaceAll('.', '\\.');
    expect(stderr).toMatch(new RegExp(`^Could not commit ${file}: .*ignored`, 's'));
  });
});
