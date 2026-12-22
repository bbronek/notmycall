import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../src/defaults.js';
import { stateDir, TicketStore } from '../../src/state.js';
import { text } from '../../src/texts.js';
import type { AskRequest } from '../../src/types.js';
import { CHANNEL, FakeSlack, platformError, requestError } from '../transports/fake-slack.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ASKED = '2027-01-12T10:09:41Z';
const LATER = '2027-01-12T10:24:10Z';
const GRACE_PASSED = '2027-01-12T10:25:10Z';
const NEXT_DAY = '2027-01-13T11:00:00Z';
const CHECKOUT = '2027-01-12-guest-checkout';
const SEARCH = '2027-01-12-search-ranking';
const PRIYA = 'U012ABCDEF';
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

const searchRanking: AskRequest = {
  question: 'Should search rank products in stock above cheaper ones?',
  title: 'search ranking',
  options: ['Stock first', 'Price first'],
  recommendation: 0,
  kind: 'ux',
  paths: ['app/search/rank.rb'],
  askedBy: 'claude-code',
};

const refundPolicy: AskRequest = {
  question: 'Should refunds go back to the original card only?',
  title: 'refund policy',
  options: ['Original card only', 'Store credit allowed'],
  recommendation: 0,
  kind: 'pricing',
  paths: ['app/checkout/refund.rb'],
  askedBy: 'claude-code',
  confirmNew: true,
};

describe('Engine when Slack fails', () => {
  let repo: ReturnType<typeof engineRepo>;
  let slack: FakeSlack;

  beforeEach(() => {
    repo = engineRepo(config);
    slack = new FakeSlack();
  });

  afterEach(() => {
    repo.remove();
  });

  function engine(at: string, during?: (elapsed: number) => Promise<void>) {
    return repo.engine(fakeClock(at, during), repo.root, slack);
  }

  async function tickets() {
    return new TicketStore(await stateDir(repo.root)).list();
  }

  function called(method: string): number {
    return slack.calls.filter((call) => call.method === method).length;
  }

  async function events(): Promise<string[]> {
    const file = join(await stateDir(repo.root), 'events.jsonl');
    const lines = existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
    return lines.map((line) => (JSON.parse(line) as { event: string }).event);
  }

  it('records the can-wait assumption when Slack is down and delivers the question at the next sync', async () => {
    slack.fail('chat.postMessage', requestError());

    const result = await engine(ASKED).ask(guestCheckout);

    expect(result).toMatchObject({
      status: 'assumed',
      decision: { status: 'assumed', assumed: 0, awaiting: 'priya' },
      next:
        'Proceed on your recommendation. A different answer will come back as an open follow-up. Sending the ' +
        'question failed, so it goes out at the next sync. A request error occurred: getaddrinfo ENOTFOUND slack.com.',
    });
    expect(readDecision(repo.root, CHECKOUT)).toMatchObject({ status: 'assumed', awaiting: 'priya' });
    expect(await tickets()).toEqual([expect.not.objectContaining({ ref: expect.anything() })]);
    expect(await events()).toEqual(['ask', 'assumed']);

    slack.restore('chat.postMessage');
    await engine(LATER).sync();
    await engine(GRACE_PASSED).sync();

    const [message, ...more] = slack.messages();
    expect(more).toEqual([]);
    expect(message?.text).toContain('Should guests be able to check out without an account?');
    expect(await tickets()).toEqual([expect.objectContaining({ ref: { channel: CHANNEL, ts: message?.ts } })]);
    expect(await events()).toEqual(['ask', 'assumed', 'delivered']);
  });

  it('ends a sync once two questions in a row fail to send, and posts each question once Slack works again', async () => {
    slack.fail('chat.postMessage', requestError());
    await engine(ASKED).ask(guestCheckout);
    await engine(ASKED).ask(searchRanking);
    await engine(ASKED).ask(refundPolicy);
    const tried = called('chat.postMessage');

    await engine(LATER).sync();
    expect(called('chat.postMessage') - tried).toBe(2);
    expect(called('reactions.get')).toBe(0);

    slack.restore('chat.postMessage');
    await engine(LATER).sync();
    await engine(GRACE_PASSED).sync();
    expect(slack.messages().map(({ text }) => text.split('\n')[1])).toEqual([
      'Should guests be able to check out without an account?',
      'Should refunds go back to the original card only?',
      'Should search rank products in stock above cheaper ones?',
    ]);
  });

  it('posts a question that failed to send once when two syncs retry it at the same time', async () => {
    slack.fail('chat.postMessage', requestError());
    await engine(ASKED).ask(guestCheckout);
    slack.restore('chat.postMessage');

    await Promise.all([engine(LATER).sync(), engine(LATER).sync()]);
    slack.react(PRIYA, 'two');
    await engine(LATER).sync();
    await engine(GRACE_PASSED).sync();

    expect(slack.messages()).toHaveLength(1);
    expect(readDecision(repo.root, CHECKOUT)).toMatchObject({ status: 'decided', chosen: 1, decidedBy: 'priya' });
  });

  it('delivers a question again once a delivery cut off midway has gone stale', async () => {
    slack.fail('chat.postMessage', requestError());
    await engine(ASKED).ask(guestCheckout);
    slack.restore('chat.postMessage');
    await new TicketStore(await stateDir(repo.root)).claimDelivery(CHECKOUT, new Date(ASKED));

    await engine(ASKED).sync();
    expect(slack.messages()).toEqual([]);
    await engine(LATER).sync();

    expect(slack.messages()).toHaveLength(1);
  });

  it('refuses a blocking question when Slack is down and leaves nothing behind', async () => {
    slack.fail('chat.postMessage', platformError('invalid_auth'));

    const result = await engine(ASKED).ask({ ...guestCheckout, priority: 'blocking' });

    expect(result).toEqual({
      status: 'refused',
      reason: 'transport',
      messages: ['An API error occurred: invalid_auth.'],
      next: text('next.refused_transport'),
      openFollowUps: [],
    });
    expect(await tickets()).toEqual([]);
    expect(existsSync(join(repo.root, 'decisions'))).toBe(false);
    expect(await events()).toEqual([]);

    slack.restore('chat.postMessage');
    await engine(LATER).sync();
    expect(slack.messages()).toEqual([]);
  });

  it('does not post a question again while its first delivery is still running', async () => {
    const post = slack.chat.postMessage;
    let synced = false;
    slack.chat.postMessage = async (args) => {
      if (!synced) {
        synced = true;
        await engine(ASKED).sync();
      }
      return post(args);
    };

    await engine(ASKED).ask(guestCheckout);

    expect(slack.messages()).toHaveLength(1);
  });

  it('keeps an empty reference for a transport that returns none, so the question is not delivered again', async () => {
    const local = engineRepo();
    try {
      await local.engine(fakeClock(ASKED)).ask(guestCheckout);
      await local.engine(fakeClock(LATER)).sync();

      expect(await new TicketStore(await stateDir(local.root)).list()).toEqual([expect.objectContaining({ ref: {} })]);
      const log = readFileSync(join(await stateDir(local.root), 'events.jsonl'), 'utf8');
      expect(log.match(/"delivered"/g)).toHaveLength(1);
    } finally {
      local.remove();
    }
  });

  function stopAnswering(clock: ReturnType<typeof fakeClock>): void {
    const hang = async (): Promise<never> => {
      await clock.sleep(DEFAULTS.slack.requestTimeoutMs);
      throw requestError();
    };
    slack.auth.test = hang;
    slack.chat.getPermalink = hang;
    slack.reactions.add = hang;
    slack.reactions.get = hang;
    slack.conversations.replies = hang;
  }

  function spent(clock: ReturnType<typeof fakeClock>): number {
    return clock.slept.reduce((sum, ms) => sum + ms, 0);
  }

  it('returns within the wait when Slack stops answering after the question was posted', async () => {
    const clock = fakeClock(ASKED);
    stopAnswering(clock);

    const result = await repo.engine(clock, repo.root, slack).ask({ ...guestCheckout, priority: 'blocking' });

    expect(result.status).toBe('pending');
    expect(spent(clock)).toBeLessThanOrEqual(45_000 + DEFAULTS.slack.requestTimeoutMs);
  });

  it('keeps syncing the newer questions when the message of an older one was deleted', async () => {
    await engine(ASKED).ask(guestCheckout);
    await engine(ASKED).ask(searchRanking);
    const [checkout, search] = slack.messages();
    slack.react('U078MNOPQR', 'two', search?.ts);
    const get = slack.reactions.get;
    slack.reactions.get = async (args) => {
      if (args.timestamp === checkout?.ts) throw platformError('message_not_found');
      return get(args);
    };

    await engine(LATER).sync();
    await engine(GRACE_PASSED).sync();

    expect(readDecision(repo.root, SEARCH)).toMatchObject({ status: 'decided', chosen: 1, decidedBy: 'sam' });
    expect((await tickets()).map(({ id }) => id)).toEqual([CHECKOUT]);
  });

  it('still falls back on a blocking question nobody answered in time while Slack is down', async () => {
    await engine(ASKED).ask({ ...guestCheckout, priority: 'blocking' });
    slack.fail('reactions.get', requestError());

    await engine(NEXT_DAY).sync();

    expect(readDecision(repo.root, CHECKOUT)).toMatchObject({ status: 'assumed', timedOut: true, assumed: 0 });
  });

  it('records an answer from the command line when Slack fails to confirm it', async () => {
    await engine(ASKED).ask(guestCheckout);
    slack.fail('chat.postMessage', requestError());

    const decision = await engine(LATER).answer(CHECKOUT, { option: 1, by: 'priya' });

    expect(decision).toMatchObject({ status: 'decided', chosen: 1 });
    expect(readDecision(repo.root, CHECKOUT)).toMatchObject({ status: 'decided', chosen: 1 });
    expect(await tickets()).toEqual([]);
  });
});
