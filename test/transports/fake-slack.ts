import type { SlackApi } from '../../src/transports/slack.js';

export const CHANNEL = 'C0123456789';

const PARTIAL_USERS = 3;

type Arguments<Method extends (args: never) => unknown> = Parameters<Method>[0];

interface Message {
  channel: string;
  ts: string;
  user: string;
  text: string;
  threadTs?: string;
  reactions: Map<string, string[]>;
}

export function platformError(error: string): Error {
  return Object.assign(new Error(`An API error occurred: ${error}`), {
    code: 'slack_webapi_platform_error',
    data: { ok: false, error },
  });
}

export function rateLimitedError(retryAfter: number): Error {
  const message = `A rate-limit has been reached, you may retry this request in ${retryAfter} seconds`;
  return Object.assign(new Error(message), { code: 'slack_webapi_rate_limited_error', retryAfter });
}

export function requestError(): Error {
  const original = new Error('getaddrinfo ENOTFOUND slack.com');
  return Object.assign(new Error(`A request error occurred: ${original.message}`), {
    code: 'slack_webapi_request_error',
    original,
  });
}

export function httpError(statusCode: number): Error {
  return Object.assign(new Error(`An HTTP protocol error occurred: statusCode = ${statusCode}`), {
    code: 'slack_webapi_http_error',
    statusCode,
  });
}

export class FakeSlack implements SlackApi {
  readonly bot = 'U0BOT00001';
  readonly calls: { method: string; args: object }[] = [];
  readonly known = new Set([CHANNEL]);
  readonly joined = new Set([CHANNEL]);
  private readonly posted: Message[] = [];
  private readonly failures = new Map<string, Error>();

  readonly auth = {
    test: async () => {
      this.call('auth.test', {});
      return { ok: true, user_id: this.bot };
    },
  };

  readonly chat = {
    postMessage: async (args: Arguments<SlackApi['chat']['postMessage']>) => {
      this.call('chat.postMessage', args);
      const { ts } = this.write(args.channel, this.bot, args.text, args.thread_ts);
      return { ok: true, channel: args.channel, ts };
    },
    getPermalink: async (args: Arguments<SlackApi['chat']['getPermalink']>) => {
      this.call('chat.getPermalink', args);
      const { channel, ts, threadTs } = this.find(args.channel, args.message_ts);
      const link = `https://acme.slack.com/archives/${channel}/p${ts.replace('.', '')}`;
      const permalink = threadTs === undefined ? link : `${link}?thread_ts=${threadTs}&cid=${channel}`;
      return { ok: true, channel, permalink };
    },
  };

  readonly reactions = {
    add: async (args: Arguments<SlackApi['reactions']['add']>) => {
      this.call('reactions.add', args);
      const { ts, reactions } = this.find(args.channel, args.timestamp);
      if (reactions.get(args.name)?.includes(this.bot)) throw platformError('already_reacted');
      this.react(this.bot, args.name, ts);
      return { ok: true };
    },
    get: async (args: Arguments<SlackApi['reactions']['get']>) => {
      this.call('reactions.get', args);
      const reactions = [...this.find(args.channel, args.timestamp).reactions]
        .filter(([, users]) => users.length > 0)
        .map(([name, users]) => {
          const listed = args.full ? users : users.slice(0, PARTIAL_USERS);
          return { name, users: listed, count: users.length };
        });
      return { ok: true, type: 'message', message: { reactions } };
    },
  };

  readonly conversations = {
    replies: async (args: Arguments<SlackApi['conversations']['replies']>) => {
      this.call('conversations.replies', args);
      const parent = this.find(args.channel, args.ts);
      const messages = [parent, ...this.thread(parent.ts)].map(({ ts, user, text }) => ({ ts, user, text }));
      return { ok: true, messages };
    },
    history: async (args: Arguments<SlackApi['conversations']['history']>) => {
      this.call('conversations.history', args);
      const latest = this.messages().filter(({ channel }) => channel === args.channel).reverse().slice(0, args.limit);
      return { ok: true, messages: latest.map(({ ts, user, text }) => ({ ts, user, text })) };
    },
  };

  messages(): Message[] {
    return this.posted.filter((message) => message.threadTs === undefined);
  }

  thread(ts = this.latest().ts): Message[] {
    return this.posted.filter((message) => message.threadTs === ts);
  }

  reply(user: string, text: string, ts = this.latest().ts): void {
    this.write(CHANNEL, user, text, this.find(CHANNEL, ts).ts);
  }

  react(user: string, name: string, ts = this.latest().ts): void {
    const message = this.find(CHANNEL, ts);
    message.reactions.set(name, [...(message.reactions.get(name) ?? []), user]);
  }

  unreact(user: string, name: string, ts = this.latest().ts): void {
    const message = this.find(CHANNEL, ts);
    message.reactions.set(name, (message.reactions.get(name) ?? []).filter((reacted) => reacted !== user));
  }

  fail(method: string, error: Error): void {
    this.failures.set(method, error);
  }

  restore(method: string): void {
    this.failures.delete(method);
  }

  private call(method: string, args: { channel?: string }): void {
    this.calls.push({ method, args });
    const failure = this.failures.get(method);
    if (failure !== undefined) throw failure;
    if (args.channel === undefined) return;
    if (!this.known.has(args.channel)) throw platformError('channel_not_found');
    if (!this.joined.has(args.channel)) throw platformError('not_in_channel');
  }

  private latest(): Message {
    const message = this.messages().at(-1);
    if (message === undefined) throw new Error('Nothing was posted to the channel yet.');
    return message;
  }

  private write(channel: string, user: string, text: string, threadTs?: string): Message {
    const ts = `${1799748581 + this.posted.length}.000100`;
    const message = { channel, ts, user, text, threadTs, reactions: new Map<string, string[]>() };
    this.posted.push(message);
    return message;
  }

  private find(channel: string, ts: string): Message {
    const message = this.posted.find((candidate) => candidate.channel === channel && candidate.ts === ts);
    if (message === undefined) throw platformError('message_not_found');
    return message;
  }
}
