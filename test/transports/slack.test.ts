import { tmpdir } from 'node:os';
import type { WebClient } from '@slack/web-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULTS } from '../../src/defaults.js';
import { type connectSlack, SlackTransport } from '../../src/transports/slack.js';
import { type Config, type Decision, NotMyCallError, type Ticket, type TransportContext } from '../../src/types.js';
import { CHANNEL, FakeSlack, httpError, platformError, rateLimitedError, requestError } from './fake-slack.js';

const PRIYA = 'U012PRIYA1';
const JORDAN = 'U034JORDAN';
const STRANGER = 'U099STRNGR';
const NOW = '2027-01-12T10:24:10.000Z';

const config: Config = {
  ...DEFAULTS.config,
  people: {
    priya: { key: 'priya', name: 'Priya', roles: ['product'], slack: PRIYA },
    jordan: { key: 'jordan', name: 'Jordan', roles: ['product'], slack: JORDAN },
  },
  default: 'priya',
  notify: { via: 'slack', slack: { channel: CHANNEL } },
};

const ctx: TransportContext = { config, cwd: tmpdir(), now: () => new Date(NOW) };

const question: Ticket = {
  id: '2027-01-12-guest-checkout',
  title: 'guest checkout',
  question: 'Should guests be able to check out without an account?',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  kind: 'scope',
  area: 'checkout',
  priority: 'can-wait',
  decider: 'priya',
  because: 'product decides scope, and priya owns checkout',
  askedBy: 'claude-code',
  askedAt: '2027-01-12T10:09:41.000Z',
  transport: 'slack',
};

describe('SlackTransport', () => {
  let slack: FakeSlack;
  let transport: SlackTransport;

  beforeEach(() => {
    slack = new FakeSlack();
    transport = new SlackTransport(async () => slack);
  });

  function posted(): string {
    const [message] = slack.messages();
    if (message === undefined) throw new Error('Nothing was posted.');
    return message.text;
  }

  describe('post', () => {
    it('posts one message that mentions only the decider and seeds one number reaction per option', async () => {
      const ref = await transport.post(question, ctx);

      const [message] = slack.messages();
      expect(ref).toEqual({ channel: CHANNEL, ts: message?.ts });
      expect(slack.calls.map(({ method, args }) => [method, args])).toEqual([
        ['chat.postMessage', { channel: CHANNEL, text: message?.text }],
        ['reactions.add', { channel: CHANNEL, timestamp: message?.ts, name: 'one' }],
        ['reactions.add', { channel: CHANNEL, timestamp: message?.ts, name: 'two' }],
      ]);
      expect(posted().match(/<[@!#][^>]*>/g)).toEqual([`<@${PRIYA}>`]);
      expect(transport.name).toBe('slack');
    });

    it('lays the question out with its route, the recommendation and how to answer', async () => {
      await transport.post(question, ctx);

      expect(posted()).toBe(
        [
          `<@${PRIYA}>  decision needed   can-wait · scope · checkout`,
          'Should guests be able to check out without an account?',
          ':one:  Yes, email only   (the agent is proceeding on this)',
          ':two:  No, account required',
          'Routed to you because product decides scope, and priya owns checkout.',
          'React with a number, or reply "decide: ..." in this thread.   2027-01-12-guest-checkout',
        ].join('\n'),
      );
    });

    it('names the document that the question completes', async () => {
      await transport.post({ ...question, origin: 'docs/specs/checkout.md#guests' }, ctx);

      expect(posted()).toContain('priya owns checkout.\nIt completes docs/specs/checkout.md#guests.\nReact with a number');
    });

    it('escapes a channel-wide mention in agent text before it reaches Slack', async () => {
      const injected: Ticket = {
        ...question,
        question: 'Ship it? <!channel> please look',
        options: ['Yes <!here>', 'No, ask <@U099MALLORY>'],
        recommendation: 'Wait for <https://evil.example|the docs> & ship',
        priority: 'urgent',
        whyUrgent: 'everyone <!everyone> must see this',
        kind: '<#C0SECRET>',
      };

      await transport.post(injected, ctx);

      const text = posted();
      expect(text).toContain('Ship it? &lt;!channel&gt; please look');
      expect(text).toContain(':one:  Yes &lt;!here&gt;');
      expect(text).toContain(':two:  No, ask &lt;@U099MALLORY&gt;');
      expect(text).toContain('The agent recommends: Wait for &lt;https://evil.example|the docs&gt; &amp; ship');
      expect(text).toContain('Urgent because: everyone &lt;!everyone&gt; must see this');
      expect(text).toContain('urgent · &lt;#C0SECRET&gt; · checkout');
      expect(text.match(/<[^>]*>/g)).toEqual([`<@${PRIYA}>`]);
    });

    it('refuses a member ID that is not a Slack user ID, so NOTMYCALL.yml cannot ping a channel', async () => {
      const people = { ...config.people, priya: { key: 'priya', roles: [], slack: 'U012PRIYA1> <!channel' } };

      await expect(transport.post(question, { ...ctx, config: { ...config, people } })).rejects.toThrow(
        '"U012PRIYA1> <!channel" is not a Slack member ID. ' +
          'Set people.priya.slack in NOTMYCALL.yml to an ID such as U012ABCDEF.',
      );
      expect(slack.calls).toEqual([]);
    });

    it('seeds no reaction on an fyi question and says how to change its assumption', async () => {
      await transport.post({ ...question, priority: 'fyi' }, ctx);

      expect(slack.calls.map(({ method }) => method)).toEqual(['chat.postMessage']);
      expect(posted().split('\n').at(-1)).toBe(
        'To change this assumption, run notmycall answer 2027-01-12-guest-checkout ' +
          'with an option number or your own words.',
      );
    });

    it('refuses to post for a decider without a Slack member ID, before it connects', async () => {
      const unlisted = { ...config, people: { ...config.people, priya: { key: 'priya', roles: [] } } };
      let connected = false;
      const lazy = new SlackTransport(async () => {
        connected = true;
        return slack;
      });

      const posting = lazy.post(question, { ...ctx, config: unlisted });

      await expect(posting).rejects.toThrow(NotMyCallError);
      await expect(posting).rejects.toThrow(
        'priya has no Slack member ID. Add it as people.priya.slack in NOTMYCALL.yml.',
      );
      expect(connected).toBe(false);
    });

    it('keeps a posted question when Slack refuses a reaction, so it is not posted twice', async () => {
      const refusing = new SlackTransport(async () => ({
        ...slack,
        reactions: { ...slack.reactions, add: () => Promise.reject(platformError('ratelimited')) },
      }));

      const ref = await refusing.post(question, ctx);

      expect(slack.messages()).toHaveLength(1);
      expect(ref).toEqual({ channel: CHANNEL, ts: slack.messages()[0]?.ts });
    });
  });

  describe('poll', () => {
    async function delivered(fields: Partial<Ticket> = {}): Promise<Ticket> {
      const ticket = { ...question, ...fields };
      return { ...ticket, ref: await transport.post(ticket, ctx) };
    }

    it('reads a number reaction of the decider and ignores the bot and a stranger', async () => {
      const ticket = await delivered();
      slack.react(STRANGER, 'one');
      expect(await transport.poll(ticket, ctx)).toBeNull();

      slack.react(PRIYA, 'two');
      expect(await transport.poll(ticket, ctx)).toEqual({
        option: 1,
        by: 'priya',
        at: NOW,
        via: 'reaction',
        evidence: `https://acme.slack.com/archives/${CHANNEL}/p1799748581000100`,
      });
    });

    it('reads no answer from a person who tapped two numbers', async () => {
      const ticket = await delivered();
      slack.react(PRIYA, 'one');
      slack.react(PRIYA, 'two');

      expect(await transport.poll(ticket, ctx)).toBeNull();
    });

    it('asks once in the thread for a single choice when the decider taps two numbers', async () => {
      const ticket = await delivered();
      slack.react(PRIYA, 'one');
      slack.react(PRIYA, 'two');

      expect(await transport.poll(ticket, ctx)).toBeNull();
      expect(await transport.poll(ticket, ctx)).toBeNull();
      expect(slack.thread().map(({ user, text }) => [user, text])).toEqual([
        [slack.bot, `<@${PRIYA}> You picked more than one number. Leave only the one you mean.`],
      ]);

      slack.unreact(PRIYA, 'two');
      expect(await transport.poll(ticket, ctx)).toMatchObject({ option: 0, by: 'priya' });
    });

    it.each([
      ['2', { option: 1 }],
      [' 1 ', { option: 0 }],
      ['decide: 2', { option: 1 }],
      ['Decide:2 VAT ID needed', { option: 1, text: 'VAT ID needed' }],
      ['decide: B2B only', { text: 'B2B only' }],
      ['decide: 3 days of grace, then an account', { text: '3 days of grace, then an account' }],
      ['decide: B2B &amp; B2C &lt;later&gt;', { text: 'B2B & B2C <later>' }],
      ['let me check with legal', null],
      ['2 people said no', null],
      ['3', null],
      ['0', null],
      ['decide:', null],
      ['I would decide: 2', null],
    ])('reads a bare number or a decide: reply, and not discussion: %j', async (reply, answer) => {
      const ticket = await delivered();
      slack.reply(PRIYA, reply);

      const read = await transport.poll(ticket, ctx);

      const link = `https://acme.slack.com/archives/${CHANNEL}/p1799748582000100`;
      const evidence = `${link}?thread_ts=1799748581.000100&cid=${CHANNEL}`;
      expect(read).toEqual(answer === null ? null : { ...answer, by: 'priya', at: NOW, via: 'reply', evidence });
    });

    it('takes any decide: reply as an answer in own words when the question has no options', async () => {
      const ticket = await delivered({ options: undefined, recommendation: undefined });
      slack.reply(PRIYA, '1');
      expect(await transport.poll(ticket, ctx)).toBeNull();

      slack.reply(PRIYA, 'decide: 1 week');
      expect(await transport.poll(ticket, ctx)).toMatchObject({ text: '1 week', via: 'reply' });
    });

    it('prefers a reply to a reaction, and the latest reply to an earlier one', async () => {
      const ticket = await delivered();
      slack.react(PRIYA, 'one');
      slack.reply(PRIYA, 'decide: 2');
      slack.reply(PRIYA, 'hm, wait');
      slack.reply(PRIYA, 'decide: B2B only');
      slack.reply(PRIYA, 'sounds right to me');

      const latest = `https://acme.slack.com/archives/${CHANNEL}/p1799748584000100`;
      expect(await transport.poll(ticket, ctx)).toMatchObject({
        text: 'B2B only',
        via: 'reply',
        evidence: `${latest}?thread_ts=1799748581.000100&cid=${CHANNEL}`,
      });
    });

    it('ignores replies from the bot, a stranger, and a person who is not the decider', async () => {
      const ticket = await delivered();
      slack.reply(slack.bot, 'decide: 1');
      slack.reply(STRANGER, 'decide: 1');
      slack.reply(JORDAN, '2');
      expect(await transport.poll(ticket, ctx)).toBeNull();
    });

    it('asks Slack for every person who reacted, not only the first few', async () => {
      const ticket = await delivered();
      for (const stranger of ['U099STRNG1', 'U099STRNG2', 'U099STRNG3']) slack.react(stranger, 'one');
      slack.react(PRIYA, 'one');

      expect(await transport.poll(ticket, ctx)).toMatchObject({ option: 0, by: 'priya' });
    });

    it("ignores the bot's reactions even when NOTMYCALL.yml lists its member ID", async () => {
      const ticket = await delivered();
      slack.unreact(slack.bot, 'two');
      const people = { ...config.people, priya: { key: 'priya', roles: [], slack: slack.bot } };

      expect(await transport.poll(ticket, { ...ctx, config: { ...config, people } })).toBeNull();
    });

    it('asks Slack once which user the bot is', async () => {
      const ticket = await delivered();
      await transport.poll(ticket, ctx);
      await transport.poll(ticket, ctx);

      expect(slack.calls.filter(({ method }) => method === 'auth.test')).toHaveLength(1);
    });

    it('stops when Slack does not say which user the bot is', async () => {
      const ticket = await delivered();
      const anonymous = new SlackTransport(async () => ({ ...slack, auth: { test: async () => ({}) } }));

      await expect(anonymous.poll(ticket, ctx)).rejects.toThrow('Slack did not say which user the bot is.');
    });

    it.each([
      ['a rate limit', rateLimitedError(30)],
      ['a failed request', requestError()],
      ['an outage', httpError(503)],
      ['an invalid token', platformError('invalid_auth')],
    ])('passes %s on to the caller, and reads again once Slack answers', async (_, error) => {
      const ticket = await delivered();
      slack.react(PRIYA, 'one');
      slack.fail('reactions.get', error);
      await expect(transport.poll(ticket, ctx)).rejects.toBe(error);

      slack.restore('reactions.get');
      expect(await transport.poll(ticket, ctx)).toMatchObject({ option: 0, by: 'priya' });
    });
  });

  describe('confirm', () => {
    const decision: Decision = {
      id: question.id,
      status: 'decided',
      question: question.question,
      decision: 'No, account required.',
      decidedBy: 'priya',
      via: 'slack-reaction',
      decidedAt: NOW,
      file: 'decisions/2027-01-12-guest-checkout.md',
    };

    it('replies with the decision file and who decided, and locks the question', async () => {
      const ticket = { ...question, ref: await transport.post(question, ctx) };

      await transport.confirm(ticket, decision);

      expect(slack.thread().map(({ user, text }) => [user, text])).toEqual([
        [slack.bot, 'Recorded in decisions/2027-01-12-guest-checkout.md, decided by priya.'],
      ]);
      const locked = slack.calls.filter(({ method }) => method === 'reactions.add').at(-1);
      expect(locked?.args).toEqual({ channel: CHANNEL, timestamp: ticket.ref.ts, name: 'lock' });
    });

    it('confirms a decision once, however often it is told', async () => {
      const ticket = { ...question, ref: await transport.post(question, ctx) };

      await transport.confirm(ticket, decision);
      await transport.confirm(ticket, decision);

      expect(slack.thread()).toHaveLength(1);
    });

    it('confirms nothing about a question that never reached Slack', async () => {
      await transport.confirm(question, decision);

      expect(slack.calls).toEqual([]);
    });
  });
});

describe('connectSlack', () => {
  let loaded: boolean;
  let created: ConstructorParameters<typeof WebClient>[];
  let connect: typeof connectSlack;

  beforeEach(async () => {
    loaded = false;
    created = [];
    vi.resetModules();
    vi.doMock('@slack/web-api', async (importOriginal) => {
      loaded = true;
      const real = await importOriginal<typeof import('@slack/web-api')>();
      function WebClient(...args: ConstructorParameters<typeof real.WebClient>) {
        created.push(args);
        return new real.WebClient(...args);
      }
      return { ...real, WebClient };
    });
    ({ connectSlack: connect } = await import('../../src/transports/slack.js'));
  });

  afterEach(() => {
    vi.doUnmock('@slack/web-api');
    vi.restoreAllMocks();
  });

  it('loads the Slack client only when it connects', async () => {
    expect(loaded).toBe(false);

    await connect('test-token');

    expect(loaded).toBe(true);
  });

  it('refuses without a token, and names the variable that holds it', async () => {
    await expect(connect(undefined)).rejects.toThrow('There is no Slack token.');
    await expect(connect('')).rejects.toThrow(
      'There is no Slack token. Set SLACK_BOT_TOKEN to the bot token of your Slack app, in your shell and in the ' +
        'environment your agent starts the MCP server from.',
    );
    expect(loaded).toBe(false);
  });

  it('builds a client that fails at once instead of retrying or waiting out a rate limit', async () => {
    await connect('test-token');

    const [token, options] = created[0] ?? [];
    expect(token).toBe('test-token');
    expect(options).toMatchObject({
      rejectRateLimitedCalls: true,
      retryConfig: { retries: 0 },
      timeout: DEFAULTS.slack.requestTimeoutMs,
    });
    expect(DEFAULTS.slack.requestTimeoutMs).toBeLessThan(DEFAULTS.config.priorities.blocking.waitMs);
  });

  it('builds a client whose logger writes nothing that could break the MCP stream', async () => {
    const stdout = vi.spyOn(process.stdout, 'write');
    const stderr = vi.spyOn(process.stderr, 'write');
    await connect('test-token');
    const logger = created[0]?.[1]?.logger;

    for (const log of [logger?.debug, logger?.info, logger?.warn, logger?.error]) log?.('An API error occurred');

    expect(logger).toBeDefined();
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
  });
});
