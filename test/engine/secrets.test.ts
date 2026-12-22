import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stateDir } from '../../src/state.js';
import type { AskRequest } from '../../src/types.js';
import { FakeSlack } from '../transports/fake-slack.js';
import { engineRepo, fakeClock, isolateFromGit } from './repo.js';

isolateFromGit();

const ASKED = '2027-01-12T10:09:41Z';
const ACCESS_KEY = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
const config = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'slack.yml'), 'utf8');

const guestCheckout: AskRequest = {
  question: 'Should guests be able to check out without an account?',
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  kind: 'scope',
  paths: ['app/checkout/cart.rb'],
  askedBy: 'claude-code',
};

describe('Engine secret scan', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  it('refuses a question that holds a cloud access key before any call to Slack, and writes nothing', async () => {
    repo = engineRepo(config);
    const slack = new FakeSlack();
    const context = `The deploy job fails with key ${ACCESS_KEY} in its log.`;

    const result = await repo.engine(fakeClock(ASKED), repo.root, slack).ask({ ...guestCheckout, context });

    expect(result).toEqual({
      status: 'refused',
      reason: 'secret',
      messages: ['context: what looks like a secret starts at character 31.'],
      next: 'Remove the secret, then ask again.',
      openFollowUps: [],
    });
    expect(JSON.stringify(result)).not.toContain(ACCESS_KEY);
    expect(slack.calls).toEqual([]);
    expect(existsSync(await stateDir(repo.root))).toBe(false);
    expect(existsSync(join(repo.root, 'decisions'))).toBe(false);
  });

  it('refuses a path that holds a secret, in a question and in a decision from chat', async () => {
    repo = engineRepo();
    const engine = repo.engine(fakeClock(ASKED));
    const paths = ['app/checkout/cart.rb', `config/${ACCESS_KEY}.json`];
    const refused = { reason: 'secret', messages: ['path 2: what looks like a secret starts at character 8.'] };

    expect(await engine.ask({ ...guestCheckout, paths })).toMatchObject(refused);
    expect(await engine.record({ question: 'Which login?', decision: 'The demo one', paths })).toMatchObject(refused);
    expect(existsSync(join(repo.root, 'decisions'))).toBe(false);
  });

  it('refuses a decision from chat that holds a password, and writes nothing', async () => {
    repo = engineRepo();
    const decision = ['Use the shared login with pass', 'word=hunter22 for the demo.'].join('');

    const result = await repo.engine(fakeClock(ASKED)).record({ question: 'Which login does the demo use?', decision });

    expect(result).toMatchObject({
      status: 'refused',
      reason: 'secret',
      messages: ['decision: what looks like a secret starts at character 27.'],
      next: 'Remove the secret, then ask again.',
    });
    expect(existsSync(await stateDir(repo.root))).toBe(false);
    expect(existsSync(join(repo.root, 'decisions'))).toBe(false);
  });
});
