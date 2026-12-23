import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import { decisionFile } from '../engine/repo.js';
import { buildPackage, cliRepo } from './binary.js';

const guestCheckout = [
  'ask',
  'Should guests check out without an account?',
  '--title',
  'guest checkout',
  '--option',
  'Yes, email only',
  '--option',
  'No, account required',
];

const DEFAULT_ROUTE = 'nothing claims this, so it goes to the default';

describe('notmycall check', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args);

  function ask(...args: string[]): string {
    const { stdout } = notmycall(...args);
    const id = /(\d{4}-\d{2}-\d{2}-[a-z0-9-]+)/.exec(stdout)?.[1];
    if (id === undefined) throw new Error(`No question id in: ${stdout}`);
    return id;
  }

  it('lists every open question, and says when none is open', () => {
    repo = cliRepo();
    expect(notmycall('check')).toEqual({ status: 0, stdout: `${text('cli.check_none')}\n`, stderr: '' });

    const cache = ask('ask', 'Should the product cache expire after one hour?', '--title', 'cache expiry');
    const checkout = ask(...guestCheckout, '--recommend', '1');

    expect(notmycall('check')).toEqual({
      status: 0,
      stdout:
        `${cache}     can-wait   waiting for alex   asked just now\n` +
        `${checkout}   can-wait   waiting for alex   asked just now\n`,
      stderr: '',
    });
  });

  it('shows who a waiting question went to and why, and the reason it was deferred', () => {
    repo = cliRepo();
    const id = ask(...guestCheckout);

    expect(notmycall('check', id)).toEqual({
      status: 0,
      stdout: `${id} waits for alex: ${DEFAULT_ROUTE}.\n`,
      stderr: '',
    });

    notmycall('defer', id, 'Legal has to confirm the VAT rules first');
    expect(notmycall('check', id).stdout).toBe(
      `${id} waits for alex: ${DEFAULT_ROUTE}.\nDeferred by alex: Legal has to confirm the VAT rules first\n`,
    );
  });

  it('shows the decision and its file once the question is answered', () => {
    repo = cliRepo();
    const id = ask(...guestCheckout);
    notmycall('answer', id, '2');

    expect(notmycall('check', id)).toEqual({
      status: 0,
      stdout: `Decided by alex: No, account required\nRecorded in ${decisionFile(id)}.\n`,
      stderr: '',
    });
    expect(notmycall('check').stdout).toBe(`${text('cli.check_none')}\n`);
  });

  it('shows an fyi note that has no file yet', () => {
    repo = cliRepo('people:\n  alex: {}\ndefault: alex\npriorities:\n  fyi: { file: false }\n');
    const id = ask(...guestCheckout, '--recommend', '1', '--priority', 'fyi');

    expect(notmycall('check', id)).toEqual({
      status: 0,
      stdout: `Assumed: Yes, email only\n${text('cli.ask_noted', { id })}\n`,
      stderr: '',
    });
  });

  it('prints the objects check_decision returns with --json', () => {
    repo = cliRepo();
    const id = ask(...guestCheckout);

    expect(JSON.parse(notmycall('check', '--json').stdout)).toEqual({
      status: 'open',
      tickets: [{ ticket: id, decider: 'alex', priority: 'can-wait', asked_at: expect.any(String) }],
      next: text('next.open'),
      open_follow_ups: [],
    });
    expect(JSON.parse(notmycall('check', id, '--json').stdout)).toEqual({
      status: 'pending',
      ticket: id,
      decider: 'alex',
      because: DEFAULT_ROUTE,
      asked_at: expect.any(String),
      next: text('next.pending_can_wait'),
      open_follow_ups: [],
    });
  });

  it.runIf(process.platform === 'win32')('never starts a git.exe that the repo brings along', () => {
    repo = cliRepo();
    copyFileSync(process.execPath, join(repo.root, 'git.exe'));

    expect(binary.run(repo.root, ['check'])).toMatchObject({ status: 0, stderr: '' });
  });
});
