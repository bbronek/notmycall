import { readFileSync } from 'node:fs';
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

describe('notmycall ask', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args, { NOTMYCALL_AGENT: 'review-bot' });

  it('records the recommendation as an assumption and says who was asked', () => {
    repo = cliRepo();

    const asked = notmycall(...guestCheckout, '--recommend', '1');
    const id = /decisions\/\d{4}\/\d{2}\/(\S+)\.md/.exec(asked.stdout)?.[1] ?? '';
    expect(asked).toEqual({
      status: 0,
      stdout:
        'Asked you: nothing claims this, so it goes to the default.\n' +
        `Assumption recorded in ${decisionFile(id)}\n`,
      stderr: '',
    });
    expect(id).toMatch(/^\d{4}-\d{2}-\d{2}-guest-checkout$/);
    expect(readDecision(repo.root, id)).toMatchObject({
      status: 'assumed',
      decision: 'Yes, email only',
      awaiting: 'alex',
      askedBy: 'review-bot',
    });
  });

  it('names the person a question went to, and leaves it waiting for them', () => {
    repo = cliRepo(example);

    const { stdout } = notmycall('ask', 'Upgrade the payment client to version 18?', '--kind', 'dependencies');
    const ticket = /check (\S+)\.$/m.exec(stdout)?.[1];
    expect(stdout).toBe(
      'Asked alex: tech-lead decides dependencies, and alex is first with that role.\n' +
        `Waiting. Read the answer with notmycall check ${ticket}.\n`,
    );
    expect(ticket).toMatch(/^\d{4}-\d{2}-\d{2}-upgrade-payment-client-version-18$/);
  });

  it('shows the decisions that may already answer a question instead of asking it again', () => {
    repo = cliRepo();
    const first = notmycall(...guestCheckout, '--recommend', '1').stdout;
    const id = /decisions\/\d{4}\/\d{2}\/(\S+)\.md/.exec(first)?.[1] ?? '';
    const date = readDecision(repo.root, id)?.decidedAt.slice(0, 10);
    const again = ['ask', 'Can guests check out with only an email?'];

    expect(notmycall(...again)).toEqual({
      status: 0,
      stdout:
        `${id}   assumed on ${date}\n` +
        'Q: Should guests check out without an account?\n' +
        'A: Yes, email only\n\n' +
        `${text('cli.ask_review_existing')}\n`,
      stderr: '',
    });
    expect(notmycall(...again, '--confirm-new').stdout).toMatch(/^Asked you: .*\nWaiting\. /);
  });

  it('refuses a question it cannot ask, with each problem', () => {
    repo = cliRepo();

    expect(notmycall('ask', 'Ship it on Friday?', '--priority', 'fyi')).toEqual({
      status: 1,
      stdout: '',
      stderr: `${text('ask.fyi_recommendation')}\n`,
    });
  });
});
