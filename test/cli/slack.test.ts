import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import { buildPackage, cliRepo } from './binary.js';

const slackConfig = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'slack.yml'), 'utf8');
const noToken = text('slack.token_missing', { variable: 'SLACK_BOT_TOKEN' });
const undelivered = text('next.undelivered', { cause: noToken });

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

describe('notmycall with Slack and no SLACK_BOT_TOKEN', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args);

  it('records a can-wait assumption and says the question goes out at the next sync', () => {
    repo = cliRepo(slackConfig);

    const asked = notmycall(...guestCheckout, '--recommend', '1');
    const id = /decisions\/(\S+)\.md/.exec(asked.stdout)?.[1] ?? '';
    expect(asked).toEqual({
      status: 0,
      stdout:
        'Asked priya: product decides scope, and priya is first with that role.\n' +
        `Assumption recorded in decisions/${id}.md\n` +
        `${text('next.assumed')} ${undelivered}\n`,
      stderr: '',
    });
  });

  it('refuses a blocking question and names the missing variable', () => {
    repo = cliRepo(slackConfig);

    expect(notmycall(...guestCheckout, '--priority', 'blocking')).toEqual({
      status: 1,
      stdout: '',
      stderr: `${noToken}\n${text('next.refused_transport')}\n`,
    });
  });
});
