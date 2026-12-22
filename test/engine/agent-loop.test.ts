import { afterEach, describe, expect, it } from 'vitest';
import { Engine } from '../../src/engine.js';
import type { AskRequest } from '../../src/types.js';
import { ASKED, openTickets, retries } from './agents.js';
import { engineRepo, fakeClock, isolateFromGit } from './repo.js';

isolateFromGit();

const LOOP = 'You are answering as a decider. Return escalate instead of asking.';

const CONFIG = `version: 1

people:
  priya: { name: Priya Patel, email: priya@example.com, role: founder }
  alex: { name: Alex Kim, email: alex@example.com, role: tech-lead }

agents:
  cto: { owner: alex, roles: [tech-lead] }
  pm: { owner: priya, roles: [product] }
  qa: { owner: alex, roles: [quality] }

roles:
  founder: [pricing]
  product: [scope]
  tech-lead: [architecture]
  quality: [testing]

default: priya
`;

const scope: AskRequest = {
  question: 'Should guests check out without an account?',
  title: 'guest checkout',
  options: ['Yes', 'No'],
  recommendation: 0,
  kind: 'scope',
  paths: ['app/checkout/guest.rb'],
};

const testing: AskRequest = {
  question: 'Should the checkout tests run against a real payment sandbox?',
  title: 'payment sandbox',
  options: ['Yes', 'No'],
  recommendation: 1,
  kind: 'testing',
  paths: ['test/checkout/payment_test.rb'],
};

describe('Engine guarding against loops between agent deciders', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  const engine = (at = ASKED) => repo.engine(fakeClock(at));

  it('refuses a question from cto that routes to pm while pm waits on cto', async () => {
    repo = engineRepo(CONFIG);
    await engine().ask({ ...retries, askedBy: 'pm' });

    const result = await engine().ask({ ...scope, askedBy: 'cto' });

    expect(result).toMatchObject({
      status: 'refused',
      reason: 'loop',
      messages: ['pm already waits on an answer from cto, so asking pm would loop.'],
      next: LOOP,
    });
    expect((await openTickets(repo.root)).map(({ askedBy, decider }) => [askedBy, decider])).toEqual([['pm', 'cto']]);
  });

  it('refuses a question that would close a loop through a third agent decider', async () => {
    repo = engineRepo(CONFIG);
    await engine().ask({ ...retries, askedBy: 'pm' });
    await engine().ask({ ...testing, askedBy: 'cto' });

    const result = await engine().ask({ ...scope, askedBy: 'qa' });

    expect(result).toMatchObject({ status: 'refused', reason: 'loop', next: LOOP });
    expect(result.status === 'refused' && result.messages).toEqual([
      'pm already waits on an answer from qa, so asking pm would loop.',
    ]);
  });

  it('refuses ask_decider under NOTMYCALL_DEPTH=1', async () => {
    repo = engineRepo(CONFIG);
    const clock = fakeClock(ASKED);
    const decider = new Engine({ cwd: repo.root, now: clock.now, sleep: clock.sleep, env: { NOTMYCALL_DEPTH: '1' } });

    const result = await decider.ask({ ...retries, askedBy: 'cto' });

    expect(result).toMatchObject({
      status: 'refused',
      reason: 'loop',
      messages: ['NOTMYCALL_DEPTH is 1: a command that answers as a decider cannot ask a decider.'],
      next: LOOP,
    });
    expect(await openTickets(repo.root)).toEqual([]);
  });

  it("sends an agent decider's own question to its owner", async () => {
    repo = engineRepo(CONFIG);

    const result = await engine().ask({ ...retries, askedBy: 'cto' });

    expect(result.status).toBe('assumed');
    const [ticket] = await openTickets(repo.root);
    expect(ticket).toMatchObject({ askedBy: 'cto', decider: 'alex', transport: 'local' });
  });
});
