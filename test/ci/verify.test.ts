import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { verifySlack } from '../../src/ci.js';
import { DEFAULTS } from '../../src/defaults.js';
import { CONFIG_FILE } from '../../src/names.js';
import { text } from '../../src/texts.js';
import { SlackTransport, TOKEN_VARIABLE } from '../../src/transports/slack.js';
import type { Answer, Config, Decision, Ticket, TransportContext } from '../../src/types.js';
import { CHANNEL, FakeSlack } from '../transports/fake-slack.js';

const PRIYA = 'U012PRIYA1';
const JORDAN = 'U034JORDAN';
const NOW = '2027-01-12T10:24:10.000Z';

const config: Config = {
  ...DEFAULTS.config,
  people: {
    priya: { key: 'priya', name: 'Priya', roles: ['product'], slack: PRIYA },
    jordan: { key: 'jordan', name: 'Jordan', roles: ['product'], slack: JORDAN },
    sam: { key: 'sam', name: 'Sam', roles: ['product'] },
  },
  default: 'priya',
  notify: { via: 'slack', slack: { channel: CHANNEL } },
};

const context: TransportContext = { config, cwd: tmpdir(), now: () => new Date(NOW) };

function question(id: string): Ticket {
  return {
    id,
    question: 'Should guests be able to check out without an account?',
    options: ['Yes, email only', 'No, account required'],
    recommendation: 0,
    priority: 'can-wait',
    decider: 'priya',
    because: 'product decides scope, and priya owns checkout',
    askedAt: '2027-01-12T10:09:41.000Z',
    transport: 'slack',
  };
}

function recorded(ticket: Ticket, answer: Answer): Decision {
  const option = answer.option;
  return {
    id: ticket.id,
    status: 'decided',
    question: ticket.question,
    options: ticket.options,
    decision: option === undefined ? answer.text! : ticket.options![option]!,
    ...(option === undefined ? { customAnswer: true } : { chosen: option, note: answer.text }),
    decidedBy: answer.by,
    via: answer.via === 'reaction' ? 'slack-reaction' : 'slack-reply',
    evidence: answer.evidence,
    decidedAt: answer.at,
    file: `decisions/2027/01/${ticket.id}.md`,
  };
}

async function asked(slack: FakeSlack, id: string, changes: Partial<Ticket> = {}) {
  const transport = new SlackTransport(async () => slack);
  const open = { ...question(id), ...changes };
  const ticket = { ...open, ref: await transport.post(open, context) };
  return {
    ticket,
    async answer() {
      const answer = await transport.poll(ticket, context);
      if (answer === null) throw new Error(`Nobody answered ${id} yet.`);
      return recorded(ticket, answer);
    },
  };
}

const problems = async (slack: FakeSlack, decisions: Decision[]) =>
  (await verifySlack(decisions, config, slack)).map(({ problem }) => problem);

describe('verifySlack', () => {
  it('verifies a Slack answer and fails on a forged permalink', async () => {
    const slack = new FakeSlack();
    const guests = await asked(slack, '2027-01-12-guest-checkout');
    slack.react(PRIYA, 'one');
    const reaction = await guests.answer();
    const forged = { ...reaction, evidence: `https://acme.slack.com/archives/${CHANNEL}/p1799748599000100` };

    const missing = text('ci.verify_message_missing', { evidence: forged.evidence });
    expect(await verifySlack([reaction, forged], config, slack)).toEqual([
      { id: reaction.id, file: reaction.file },
      { id: reaction.id, file: reaction.file, problem: missing },
    ]);
  });

  it("verifies a reply that picks an option with a note, and one in the decider's own words", async () => {
    const slack = new FakeSlack();
    const guests = await asked(slack, '2027-01-12-guest-checkout');
    slack.reply(PRIYA, 'decide: 2 until fraud checks exist');
    const option = await guests.answer();
    const refunds = await asked(slack, '2027-01-13-refund-window');
    slack.reply(JORDAN, 'let me check with legal');
    slack.react(PRIYA, 'one');
    slack.react(PRIYA, 'two');
    slack.reply(PRIYA, 'decide: 30 days &amp; free returns');
    const ownWords = await refunds.answer();

    expect(ownWords).toMatchObject({ customAnswer: true, decision: '30 days & free returns' });
    expect(await problems(slack, [option, ownWords])).toEqual([undefined, undefined]);
  });

  it('verifies a reply that writes out an option, recorded as that option or, as before, as own words', async () => {
    const slack = new FakeSlack();
    const guests = await asked(slack, '2027-01-12-guest-checkout');
    slack.reply(PRIYA, 'decide: no, account required');
    const { customAnswer, ...ownWords } = await guests.answer();
    const option = { ...ownWords, decision: 'No, account required', chosen: 1 };
    const other = { ...option, decision: 'Yes, email only', chosen: 0 };

    expect(await problems(slack, [option, { ...ownWords, customAnswer }, other])).toEqual([
      undefined,
      undefined,
      expect.any(String),
    ]);
  });

  it('fails an answer whose permalink leads to another question or another channel', async () => {
    const slack = new FakeSlack();
    const guests = await asked(slack, '2027-01-12-guest-checkout');
    slack.react(PRIYA, 'one');
    const reaction = await guests.answer();
    const refunds = await asked(slack, '2027-01-13-refund-window');
    slack.react(PRIYA, 'one');
    const elsewhere = { ...reaction, evidence: (await refunds.answer()).evidence };
    const otherChannel = { ...reaction, evidence: reaction.evidence!.replace(CHANNEL, 'C0999999999') };

    expect(await problems(slack, [elsewhere, otherChannel])).toEqual([
      text('ci.verify_id', { evidence: elsewhere.evidence!, id: reaction.id }),
      text('ci.verify_channel', { channel: 'C0999999999', expected: CHANNEL }),
    ]);
  });

  it('fails an answer from a message that names no decision', async () => {
    const slack = new FakeSlack();
    const guests = await asked(slack, '2027-01-12-guest-checkout');
    slack.react(PRIYA, 'one');
    const reaction = await guests.answer();
    const { ts } = await slack.chat.postMessage({ channel: CHANNEL, text: 'Guests? :one: yes :two: no' });
    slack.react(PRIYA, 'one', ts);
    const { permalink } = await slack.chat.getPermalink({ channel: CHANNEL, message_ts: ts });
    const unnamed = { ...reaction, evidence: permalink };

    expect(await problems(slack, [unnamed])).toEqual([text('ci.verify_id', { evidence: permalink, id: reaction.id })]);
  });

  it('fails an answer that names a person who did not give it', async () => {
    const slack = new FakeSlack();
    const guests = await asked(slack, '2027-01-12-guest-checkout');
    slack.react(PRIYA, 'one');
    const reaction = await guests.answer();
    const refunds = await asked(slack, '2027-01-13-refund-window');
    slack.reply(PRIYA, '2');
    const reply = await refunds.answer();

    expect(
      await problems(slack, [
        { ...reaction, decidedBy: 'jordan' },
        { ...reaction, chosen: 1, decision: 'No, account required' },
        { ...reaction, note: 'for orders over 100 only' },
        { ...reply, decidedBy: 'jordan' },
        { ...reply, decidedBy: 'sam' },
      ]),
    ).toEqual([
      text('ci.verify_reaction', { person: 'jordan', option: 1 }),
      text('ci.verify_reaction', { person: 'priya', option: 2 }),
      text('ci.verify_reaction_note'),
      text('ci.verify_author', { person: 'jordan', evidence: reply.evidence! }),
      text('slack.member_missing', { person: 'sam', file: CONFIG_FILE }),
    ]);
  });

  it('fails a reply that does not read as the recorded answer, and a reaction that links a reply', async () => {
    const slack = new FakeSlack();
    const guests = await asked(slack, '2027-01-12-guest-checkout');
    slack.reply(PRIYA, 'decide: 1 for now');
    const reply = await guests.answer();

    expect(
      await problems(slack, [
        { ...reply, chosen: 1, decision: 'No, account required' },
        { ...reply, note: 'forever' },
        { ...reply, via: 'slack-reaction' },
        { ...reply, via: 'slack-reaction', evidence: reply.evidence!.replace(/\?.*$/, '') },
      ]),
    ).toEqual([
      text('ci.verify_answer', { evidence: reply.evidence! }),
      text('ci.verify_answer', { evidence: reply.evidence! }),
      text('ci.verify_reaction_link', { evidence: reply.evidence! }),
      text('ci.verify_id', { evidence: reply.evidence!.replace(/\?.*$/, ''), id: reply.id }),
    ]);
  });

  it('fails a file whose question, options or answer were rewritten after the reaction', async () => {
    const slack = new FakeSlack();
    const limit = await asked(slack, '2027-01-12-login-limit', {
      question: 'Keep the login rate limit?',
      options: ['Yes, keep it', 'No, remove it'],
    });
    slack.react(PRIYA, 'one');
    const honest = await limit.answer();
    const evidence = honest.evidence!;
    const inverted = { question: 'Remove the login rate limit?', options: ['Yes, remove it', 'No, keep it'] };

    expect(
      await problems(slack, [
        honest,
        { ...honest, ...inverted, decision: 'Yes, remove it' },
        { ...honest, decision: 'No, remove it' },
        { ...honest, question: inverted.question },
        { ...honest, question: 'Keep the login' },
        { ...honest, options: ['Yes, keep it'] },
        { ...honest, options: ['Yes, keep it', 'No, remove it', 'Ask again'] },
        { ...honest, options: ['No, remove it', 'Yes, keep it'], decision: 'No, remove it' },
        { ...honest, options: undefined },
      ]),
    ).toEqual([
      undefined,
      text('ci.verify_question', { evidence }),
      text('ci.verify_option', { option: 1 }),
      ...Array(6).fill(text('ci.verify_question', { evidence })),
    ]);
  });

  it('fails a question that someone other than the bot posted', async () => {
    const slack = new FakeSlack();
    const guests = await asked(slack, '2027-01-12-guest-checkout');
    slack.react(PRIYA, 'one');
    const reaction = await guests.answer();
    slack.messages()[0]!.user = JORDAN;

    const problem = text('ci.verify_poster', { evidence: reaction.evidence!, variable: TOKEN_VARIABLE });
    expect(await problems(slack, [reaction])).toEqual([problem]);
  });

  it.each(['fyi', 'can-wait', 'blocking', 'urgent'] as const)('verifies every shape of an %s question', async (priority) => {
    for (const recommendation of [undefined, 0, 1, 'Ask the fraud team']) {
      const slack = new FakeSlack();
      const whyUrgent = priority === 'urgent' ? 'Checkout is down' : undefined;
      const guests = await asked(slack, '2027-01-12-guest-checkout', { priority, recommendation, whyUrgent });
      slack.react(PRIYA, 'two');

      expect(await problems(slack, [await guests.answer()])).toEqual([undefined]);
    }
  });

  it('verifies a question without options', async () => {
    const slack = new FakeSlack();
    const guests = await asked(slack, '2027-01-12-guest-checkout', { options: undefined, recommendation: undefined });
    slack.reply(PRIYA, 'decide: guests only below 100 EUR');
    const answer = await guests.answer();

    const longer = { ...answer, question: `${answer.question} And save cards?` };
    expect(await problems(slack, [answer, longer])).toEqual([
      undefined,
      text('ci.verify_question', { evidence: answer.evidence! }),
    ]);
  });

  it('verifies a question whose links, emoji and spaces Slack changed', async () => {
    const slack = new FakeSlack();
    const guests = await asked(slack, '2027-01-12-guest-checkout', {
      question: 'Follow https://example.com/a?b=1&c=2 or example.com \u{1F389}?  \nMail alex@example.com <today>',
      options: ['Ship it \u{1F680}\u{1F44D}\u{1F3FD}', 'Keep  :one: & wait'],
    });
    slack.react(PRIYA, 'one');
    const answer = await guests.answer();
    const [message] = slack.messages();
    message!.text = message!.text
      .replace('https://example.com/a?b=1&amp;c=2', '<https://example.com/a?b=1&amp;c=2>')
      .replace(' example.com', ' <http://example.com|example.com>')
      .replace('alex@example.com', '<mailto:alex@example.com|alex@example.com>')
      .replace('\u{1F389}?  \n', ':tada:?\n')
      .replace('\u{1F680}\u{1F44D}\u{1F3FD}', ':rocket::+1::skin-tone-4:');
    const rewritten = { ...answer, question: answer.question.replace('b=1', 'b=2') };
    const swapped = { ...answer, options: [answer.options![0]!, 'Keep  :two: & wait'] };

    expect(message!.text).toContain(':rocket:');
    expect(await problems(slack, [answer, rewritten, swapped])).toEqual([
      undefined,
      text('ci.verify_question', { evidence: answer.evidence! }),
      text('ci.verify_question', { evidence: answer.evidence! }),
    ]);
  });

  it('verifies a long question that Slack cut, as far as the chosen option shows', async () => {
    const slack = new FakeSlack();
    const long = (word: string) => `${word} `.repeat(400).trim();
    const options = [long('first'), long('second'), long('third')];
    const guests = await asked(slack, '2027-01-12-guest-checkout', { options });
    slack.react(PRIYA, 'one');
    const first = await guests.answer();
    slack.unreact(PRIYA, 'one');
    slack.react(PRIYA, 'two');
    const second = await guests.answer();
    slack.react(PRIYA, 'one');
    const [message] = slack.messages();
    message!.text = message!.text.slice(0, 4000);
    const problem = text('ci.verify_question', { evidence: first.evidence! });

    expect(await problems(slack, [first, { ...first, question: 'Another question?' }, second])).toEqual([
      undefined,
      problem,
      problem,
    ]);
  });

  it('fails evidence that is missing or is not a Slack message link', async () => {
    const slack = new FakeSlack();
    const guests = await asked(slack, '2027-01-12-guest-checkout');
    slack.react(PRIYA, 'one');
    const reaction = await guests.answer();
    const lookalike = reaction.evidence!.replace('acme.slack.com', 'acme.slack.com.example.org');

    expect(
      await problems(slack, [
        { ...reaction, evidence: undefined },
        { ...reaction, evidence: lookalike },
        { ...reaction, evidence: 'not a link' },
      ]),
    ).toEqual([
      text('ci.verify_evidence_missing'),
      text('ci.verify_evidence_invalid', { evidence: lookalike }),
      text('ci.verify_evidence_invalid', { evidence: 'not a link' }),
    ]);
    expect(slack.calls.filter(({ method }) => method === 'chat.postMessage')).toHaveLength(1);
  });
});
