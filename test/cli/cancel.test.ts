import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import { readDecision } from '../engine/repo.js';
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

describe('notmycall cancel', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args);

  function ask(...args: string[]): string {
    const { stdout } = notmycall(...guestCheckout, ...args);
    const id = /(\d{4}-\d{2}-\d{2}-[a-z0-9-]+)/.exec(stdout)?.[1];
    if (id === undefined) throw new Error(`No question id in: ${stdout}`);
    return id;
  }

  it('withdraws an open question in one line, so a later answer finds no question', () => {
    repo = cliRepo();
    const id = ask();
    const missing = text('error.question_missing', { id, bin: 'notmycall' });

    expect(notmycall('cancel', id)).toEqual({ status: 0, stdout: `${text('cli.cancel_done', { id })}\n`, stderr: '' });
    expect(notmycall('check').stdout).toBe(`${text('cli.check_none')}\n`);
    expect(notmycall('answer', id, '1')).toEqual({ status: 1, stdout: '', stderr: `${missing}\n` });
    expect(notmycall('cancel', id)).toEqual({ status: 1, stdout: '', stderr: `${missing}\n` });
  });

  it('keeps the assumption of a withdrawn question, awaiting nobody', () => {
    repo = cliRepo();
    const id = ask('--recommend', '1');

    expect(notmycall('cancel', id).status).toBe(0);
    const decision = readDecision(repo.root, id);
    expect(decision).toMatchObject({ status: 'assumed', decision: 'Yes, email only' });
    expect(decision?.awaiting).toBeUndefined();
  });
});
