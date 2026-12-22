import { registerHooks } from 'node:module';

interface Message {
  channel: string;
  ts: string;
  user: string;
  text: string;
  thread_ts?: string;
  reactions?: { name: string; users: string[] }[];
}

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === '@slack/web-api' ? { url: import.meta.url, shortCircuit: true } : next(specifier, context),
});

const messages: Message[] = JSON.parse(process.env.SLACK_STUB_MESSAGES ?? '[]');

function find(channel: string, ts: string): Message {
  const message = messages.find((candidate) => candidate.channel === channel && candidate.ts === ts);
  if (message !== undefined) return message;
  throw Object.assign(new Error('An API error occurred: message_not_found'), {
    data: { ok: false, error: 'message_not_found' },
  });
}

export const LogLevel = { ERROR: 'error' };

export class WebClient {
  readonly auth = { test: async () => ({ ok: true, user_id: 'U0BOT00001' }) };

  readonly conversations = {
    replies: async ({ channel, ts }: { channel: string; ts: string }) => {
      const thread = [find(channel, ts), ...messages.filter((message) => message.thread_ts === ts)];
      return { ok: true, messages: thread.map(({ ts, user, text }) => ({ ts, user, text })) };
    },
  };

  readonly reactions = {
    get: async ({ channel, timestamp }: { channel: string; timestamp: string }) => {
      return { ok: true, message: { reactions: find(channel, timestamp).reactions ?? [] } };
    },
  };
}
