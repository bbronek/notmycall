import type { Logger, LogLevel } from '@slack/web-api';
import { DEFAULTS } from '../defaults.js';
import { BIN, CONFIG_FILE } from '../names.js';
import { text } from '../texts.js';
import {
  type Answer,
  type Config,
  type Decision,
  NotMyCallError,
  type Ticket,
  type Transport,
  type TransportContext,
} from '../types.js';

interface Reactions {
  message?: { reactions?: { name?: string; users?: string[] }[] };
}

interface Reply {
  ts?: string;
  user?: string;
  text?: string;
}

interface Thread {
  messages?: Reply[];
}

export interface SlackApi {
  auth: {
    test: () => Promise<{ user_id?: string }>;
  };
  chat: {
    postMessage: (args: { channel: string; text: string; thread_ts?: string }) => Promise<{ ts?: string }>;
    getPermalink: (args: { channel: string; message_ts: string }) => Promise<{ permalink?: string }>;
  };
  reactions: {
    add: (args: { channel: string; timestamp: string; name: string }) => Promise<unknown>;
    get: (args: { channel: string; timestamp: string; full: boolean }) => Promise<Reactions>;
  };
  conversations: {
    replies: (args: { channel: string; ts: string }) => Promise<Thread>;
    history: (args: { channel: string; limit: number }) => Promise<Thread>;
  };
}

export type SlackConnector = () => Promise<SlackApi>;

export const TOKEN_VARIABLE = 'SLACK_BOT_TOKEN';

const MEMBER_ID = /^[UW][A-Z0-9]+$/;

export const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const RECORDED = 'lock';

interface Posted {
  channel: string;
  ts: string;
}

function channelOf(config: Config): string {
  const channel = config.notify.slack?.channel;
  if (channel === undefined) throw new NotMyCallError(text('slack.channel_missing', { file: CONFIG_FILE }));
  return channel;
}

function memberOf(config: Config, person: string): string {
  const member = config.people[person]?.slack;
  if (member === undefined) throw new NotMyCallError(text('slack.member_missing', { person, file: CONFIG_FILE }));
  if (!MEMBER_ID.test(member)) {
    const invalid = { person, member: JSON.stringify(member), file: CONFIG_FILE };
    throw new NotMyCallError(text('slack.member_invalid', invalid));
  }
  return member;
}

/** Slack reads `<...>` as a mention or a link, so text from an agent could otherwise ping a whole channel. */
function escape(raw: string): string {
  return raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function unescape(escaped: string): string {
  return escaped.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
}

type Asked = Pick<Ticket, 'question' | 'options' | 'recommendation' | 'priority'>;

function questionLines({ question, options = [], recommendation, priority }: Asked): string[] {
  const proceeding = priority === 'fyi' || priority === 'can-wait';
  const marker = text(proceeding ? 'slack.proceeding' : 'slack.recommended');
  const lines = [escape(question)];
  options.forEach((option, index) => {
    const line = `:${NUMBERS[index]}:  ${escape(option)}`;
    lines.push(index === recommendation ? `${line}   ${marker}` : line);
  });
  if (typeof recommendation === 'string') {
    const key = proceeding ? 'slack.proceeding_text' : 'slack.recommended_text';
    lines.push(text(key, { answer: escape(recommendation) }));
  }
  return lines;
}

function answeredInSlack({ priority }: Ticket, config: Config): boolean {
  return priority !== 'fyi' || config.priorities.fyi.file === false;
}

function howToAnswer(ticket: Ticket, config: Config): string {
  const { id, options = [] } = ticket;
  if (!answeredInSlack(ticket, config)) return text('slack.footer_fyi', { bin: BIN, id });
  return text(options.length === 0 ? 'slack.footer_reply' : 'slack.footer', { id });
}

function message(ticket: Ticket, config: Config): string {
  const mention = `<@${memberOf(config, ticket.decider)}>`;
  const labels = [ticket.priority, ticket.kind, ticket.area].filter((label) => label !== undefined).join(' · ');
  const lines = [text('slack.asked', { mention, labels: escape(labels) }), ...questionLines(ticket)];
  if (ticket.whyUrgent !== undefined) lines.push(text('slack.urgent', { reason: escape(ticket.whyUrgent) }));
  lines.push(text('slack.because', { because: escape(ticket.because) }));
  if (ticket.origin !== undefined) lines.push(text('slack.origin', { origin: escape(ticket.origin) }));
  lines.push(howToAnswer(ticket, config));
  return lines.join('\n');
}

const LINK = /<(?:[a-z][\w+.-]*:[^|<>]*\|([^<>]*)|([a-z][\w+.-]*:[^|<>]*))>/gi;
const EMOJI = /(?:[0-9#*]\uFE0F?\u20E3|[\p{Extended_Pictographic}\p{RI}\p{Emoji_Modifier}\uFE0F\u200D])+/gu;
const EMOJI_CODES = /(?::[\w+'-]+:)+/y;
const CUT_FROM = 3000;
const AFTER_OPTIONS = [
  text('slack.recommended_text', { answer: '\0' }),
  text('slack.proceeding_text', { answer: '\0' }),
  text('slack.urgent', { reason: '\0' }),
  text('slack.because', { because: '\0' }),
].map((line) => line.split('\0')[0]!);

/** True when a posted question names the decision `id`, or is so long that Slack may have cut the name off. */
export function mayAskFor(posted: string, id: string): boolean {
  return names(posted, id) || posted.length >= CUT_FROM;
}

function names(posted: string, id: string): boolean {
  return posted.split(/\s+/).includes(id);
}

/** A message without what Slack changes in it: it marks links and may trim spaces. */
function comparable(message: string): string {
  return message
    .replace(LINK, (_, label?: string, target?: string) => label ?? target ?? '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .trim();
}

/**
 * Where `expected` ends in `posted`, which must start with it, or undefined. Slack gives an emoji back as its :name:.
 * With `cut`, `posted` may also stop early.
 */
function endOf(expected: string, posted: string, cut: boolean): number | undefined {
  const words = expected.split(EMOJI);
  const emoji = expected.match(EMOJI) ?? [];
  let end = 0;
  for (const [index, part] of words.entries()) {
    if (!posted.startsWith(part, end)) return cut && part.startsWith(posted.slice(end)) ? posted.length : undefined;
    end += part.length;
    const next = emoji[index];
    if (next === undefined) continue;
    EMOJI_CODES.lastIndex = end;
    if (posted.startsWith(next, end)) end += next.length;
    else if (EMOJI_CODES.test(posted)) end = EMOJI_CODES.lastIndex;
    else return cut && end === posted.length ? end : undefined;
  }
  return end;
}

/**
 * True when `posted`, a message as Slack returns it, asks exactly this question with exactly these options. Slack
 * splits or cuts a long message, so of one that names no decision only the question and the chosen option must show.
 */
export function asksExactly(posted: string, { id, question, options, chosen }: Decision): boolean {
  const cut = !names(posted, id);
  const asked = comparable(posted.slice(posted.indexOf('\n') + 1));
  const shapes = (['can-wait', 'blocking'] as const).flatMap((priority) =>
    [undefined, ...(options ?? []).keys()].map((recommendation) =>
      questionLines({ question, options, recommendation, priority }),
    ),
  );
  return shapes.some((lines) => {
    const seen = comparable(lines.slice(0, (chosen ?? -1) + 2).join('\n'));
    if (cut && endOf(seen, asked, false) === undefined) return false;
    const end = endOf(comparable(lines.join('\n')), asked, cut);
    if (end === undefined) return false;
    return AFTER_OPTIONS.some((line) => asked.startsWith(`\n${line}`, end)) || (cut && end === asked.length);
  });
}

function delivered({ ref }: Ticket): Posted | undefined {
  return ref?.channel === undefined || ref.ts === undefined ? undefined : { channel: ref.channel, ts: ref.ts };
}

async function taps(slack: SlackApi, { channel, ts }: Posted, count: number, bot: string) {
  const { message } = await slack.reactions.get({ channel, timestamp: ts, full: true });
  const tapped = new Map<string, number[]>();
  for (const { name = '', users = [] } of message?.reactions ?? []) {
    const option = NUMBERS.indexOf(name);
    if (option === -1 || option >= count) continue;
    for (const user of users) if (user !== bot) tapped.set(user, [...(tapped.get(user) ?? []), option]);
  }
  return tapped;
}

function optionNumbered(number: string, count: number): number | undefined {
  const option = Number(number) - 1;
  return option >= 0 && option < count ? option : undefined;
}

export function parseReply(reply: string, count: number): Pick<Answer, 'option' | 'text'> | undefined {
  const words = unescape(reply).trim();
  if (/^\d+$/.test(words)) {
    const option = optionNumbered(words, count);
    return option === undefined ? undefined : { option };
  }
  const answer = /^decide:\s*(.*)$/is.exec(words)?.[1]?.trim();
  if (!answer) return undefined;
  const [, number = '', note] = /^(\d+)(?:\s+(.*))?$/s.exec(answer) ?? [];
  const option = optionNumbered(number, count);
  if (option === undefined) return { text: answer };
  return note === undefined ? { option } : { option, text: note };
}

function lastDecision(replies: Reply[], count: number) {
  const decisions = replies.flatMap(({ ts, text = '' }) => {
    const answer = parseReply(text, count);
    return answer === undefined ? [] : [{ ...answer, ts }];
  });
  return decisions.at(-1);
}

export async function botOf(slack: SlackApi): Promise<string> {
  const { user_id: bot } = await slack.auth.test();
  if (bot === undefined) throw new NotMyCallError(text('slack.bot_unknown', { variable: TOKEN_VARIABLE }));
  return bot;
}

async function permalink(slack: SlackApi, channel: string, ts: string): Promise<Pick<Answer, 'evidence'>> {
  const { permalink } = await slack.chat.getPermalink({ channel, message_ts: ts });
  return permalink === undefined ? {} : { evidence: permalink };
}

function seeded(ticket: Ticket, config: Config): string[] {
  return answeredInSlack(ticket, config) ? NUMBERS.slice(0, ticket.options?.length ?? 0) : [];
}

async function seedReactions(slack: SlackApi, channel: string, ts: string, names: string[]): Promise<void> {
  for (const name of names) await slack.reactions.add({ channel, timestamp: ts, name });
}

export class SlackTransport implements Transport {
  readonly name = 'slack';
  private readonly connect: SlackConnector;
  private botId?: string;

  constructor(connect: SlackConnector) {
    this.connect = connect;
  }

  async post(ticket: Ticket, { config }: TransportContext): Promise<Record<string, string>> {
    const channel = channelOf(config);
    const body = message(ticket, config);
    const slack = await this.connect();
    const { ts } = await slack.chat.postMessage({ channel, text: body });
    if (ts === undefined) throw new NotMyCallError(text('slack.no_reference'));
    await seedReactions(slack, channel, ts, seeded(ticket, config)).catch(() => undefined);
    return { channel, ts };
  }

  async poll(ticket: Ticket, { config, now }: TransportContext): Promise<Answer | null> {
    const message = delivered(ticket);
    const by = ticket.decider;
    const member = config.people[by]?.slack;
    if (message === undefined || member === undefined) return null;
    const slack = await this.connect();
    const bot = await this.bot(slack);
    const count = ticket.options?.length ?? 0;
    const tapped = await taps(slack, message, count, bot);
    const { messages: thread = [] } = await slack.conversations.replies(message);
    const replies = thread.filter(({ ts, user }) => ts !== message.ts && user === member && user !== bot);
    const at = now().toISOString();
    const said = lastDecision(replies, count);
    if (said !== undefined) {
      const { ts = message.ts, ...answer } = said;
      return { ...answer, by, at, via: 'reply', ...(await permalink(slack, message.channel, ts)) };
    }
    const [option, ...more] = tapped.get(member) ?? [];
    if (option === undefined) return null;
    if (more.length === 0) {
      return { option, by, at, via: 'reaction', ...(await permalink(slack, message.channel, message.ts)) };
    }
    await this.askForOne(slack, message, member, thread, bot);
    return null;
  }

  async confirm(ticket: Ticket, decision: Decision): Promise<void> {
    const message = delivered(ticket);
    if (message === undefined) return;
    const { channel, ts } = message;
    const slack = await this.connect();
    const bot = await this.bot(slack);
    const reactions = (await slack.reactions.get({ channel, timestamp: ts, full: true })).message?.reactions ?? [];
    if (reactions.some(({ name, users = [] }) => name === RECORDED && users.includes(bot))) return;
    const file = escape(decision.file ?? decision.id);
    const body = text('slack.recorded', { file, person: escape(decision.decidedBy) });
    await slack.chat.postMessage({ channel, text: body, thread_ts: ts });
    await slack.reactions.add({ channel, timestamp: ts, name: RECORDED });
  }

  private async askForOne(slack: SlackApi, { channel, ts }: Posted, member: string, thread: Reply[], bot: string) {
    const body = text('slack.single_choice', { mention: `<@${member}>` });
    if (thread.some((reply) => reply.user === bot && reply.text === body)) return;
    await slack.chat.postMessage({ channel, text: body, thread_ts: ts });
  }

  private async bot(slack: SlackApi): Promise<string> {
    return (this.botId ??= await botOf(slack));
  }
}

function silentLogger(level: LogLevel): Logger {
  const quiet = () => {};
  return {
    debug: quiet,
    info: quiet,
    warn: quiet,
    error: quiet,
    getLevel: () => level,
    setLevel: quiet,
    setName: quiet,
  };
}

export async function connectSlack(token: string | undefined): Promise<SlackApi> {
  if (!token) throw new NotMyCallError(text('slack.token_missing', { variable: TOKEN_VARIABLE }));
  const { LogLevel, WebClient } = await import('@slack/web-api');
  return new WebClient(token, {
    logger: silentLogger(LogLevel.ERROR),
    rejectRateLimitedCalls: true,
    retryConfig: { retries: 0 },
    timeout: DEFAULTS.slack.requestTimeoutMs,
  });
}
