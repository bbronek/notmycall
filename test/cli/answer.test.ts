import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import { decisionFile, readDecision } from '../engine/repo.js';
import { buildPackage, cliRepo } from './binary.js';

const example = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'example.yml'), 'utf8');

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

describe('notmycall inbox and answer', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args, { NOTMYCALL_AGENT: 'review-bot' });

  function assumed(...args: string[]): string {
    const { stdout } = notmycall(...guestCheckout, ...args);
    const id = /decisions\/\d{4}\/\d{2}\/(\S+)\.md/.exec(stdout)?.[1];
    if (id === undefined) throw new Error(`No decision file in: ${stdout}`);
    return id;
  }

  it('lists the assumed question in the inbox, and records an answer that overturns it', () => {
    repo = cliRepo();
    const id = assumed('--recommend', '1');

    expect(notmycall('inbox')).toEqual({
      status: 0,
      stdout:
        '1 question waiting\n\n' +
        `${id}   can-wait   asked by review-bot just now\n` +
        'Should guests check out without an account?\n' +
        '  1. Yes, email only        (the agent is proceeding on this)\n' +
        '  2. No, account required\n\n' +
        `${text('cli.inbox_answer', { bin: 'notmycall' })}\n`,
      stderr: '',
    });

    expect(notmycall('answer', id, '2', '--note', 'B2B only, we need the VAT ID')).toEqual({
      status: 0,
      stdout:
        `Recorded ${decisionFile(id)}   decided by you\nThis overturns the assumption (option 1).\n` +
        `Once the code matches your answer, run notmycall resolve ${id}.\n`,
      stderr: '',
    });
    expect(readDecision(repo.root, id)).toMatchObject({
      status: 'decided',
      decision: 'No, account required',
      note: 'B2B only, we need the VAT ID',
      decidedBy: 'alex',
      via: 'inbox',
      askedBy: 'review-bot',
      overturned: true,
      followUp: 'open',
    });
    expect(notmycall('inbox').stdout).toBe(`${text('cli.inbox_empty')}\n`);
  });

  it.each([
    [`Log in with ${['pass', 'word=hunter22'].join('')}`],
    ['1', '--note', `The key is ${['AKIA', 'IOSFODNN7EXAMPLE'].join('')}`],
  ])('warns when an answer holds what looks like a secret', (...reply) => {
    repo = cliRepo();
    const id = assumed('--recommend', '1');

    expect(notmycall('answer', id, ...reply).stdout).toContain(text('cli.answer_secret', { file: decisionFile(id) }));
  });

  it('refuses an empty answer, an answer with a note but no option, and an id that is not a question id', () => {
    repo = cliRepo();
    const id = assumed('--recommend', '1');
    const help = text('cli.help', { command: 'notmycall answer' });

    expect(notmycall('answer', id, '  ')).toEqual({
      status: 2,
      stdout: '',
      stderr: `${text('error.answer_empty', { id })}\n${help}\n`,
    });
    expect(notmycall('answer', id, 'Later', '--note', 'why')).toMatchObject({
      status: 2,
      stderr: `${text('cli.note_with_text')}\n${help}\n`,
    });
    expect(notmycall('answer', 'guest-checkout', '2')).toMatchObject({
      status: 2,
      stderr: `${text('cli.id_invalid', { id: 'guest-checkout' })}\n${help}\n`,
    });
    expect(notmycall('answer', '../../etc/passwd', '2').status).toBe(2);
    expect(readDecision(repo.root, id)).toMatchObject({ status: 'assumed' });
  });

  it('says decided by you when --as names the person who is typing', () => {
    repo = cliRepo();
    expect(notmycall('answer', assumed('--recommend', '1'), '1', '--as', 'alex').stdout).toContain('   decided by you\n');
  });

  it('shows each person only their questions, and needs --as when git does not say who is typing', () => {
    repo = cliRepo(example, 'priya@example.com');
    const scope = assumed('--kind', 'scope', '--path', 'app/checkout/cart.rb', '--recommend', '1');
    notmycall('ask', 'Upgrade the payment client to version 18?', '--kind', 'dependencies');

    expect(notmycall('inbox').stdout).toContain(`${scope}   can-wait   scope   asked by review-bot`);
    expect(notmycall('inbox').stdout).not.toContain('Upgrade the payment client');
    expect(notmycall('inbox', '--as', 'alex').stdout).toContain('Upgrade the payment client to version 18?');

    repo.git('config', 'user.email', 'someone@example.com');
    expect(notmycall('inbox')).toMatchObject({
      status: 1,
      stderr: `${text('config.unknown_who', { variable: 'NOTMYCALL_USER' })}\n`,
    });
    expect(notmycall('answer', scope, '2', '--as', 'samm')).toMatchObject({
      status: 1,
      stderr: `${text('cli.as_unknown', { person: 'samm', people: 'priya, sam, alex' })}\n`,
    });
    expect(notmycall('answer', scope, '2', '--as', 'alex')).toMatchObject({
      status: 1,
      stderr: `${text('error.answer_person', { id: scope, person: 'alex', decider: 'priya' })}\n`,
    });
    expect(notmycall('answer', scope, '2', '--as', 'priya').stdout).toContain('   decided by priya\n');
  });

  it.each([
    [3 * 60 * 60 * 1000, 'asked by review-bot 3 h ago\n'],
    [15 * 24 * 60 * 60 * 1000, 'asked by review-bot 15 d ago   stale\n'],
  ])('tells how long a question has waited, and marks it stale after two weeks', (waited, line) => {
    repo = cliRepo();
    const id = assumed('--recommend', '1');
    const file = join(repo.root, '.git', 'notmycall', 'tickets', `${id}.json`);
    const ticket = JSON.parse(readFileSync(file, 'utf8')) as { askedAt: string };
    writeFileSync(file, JSON.stringify({ ...ticket, askedAt: new Date(Date.now() - waited).toISOString() }));

    expect(notmycall('inbox').stdout).toContain(`${id}   can-wait   ${line}`);
  });
});
