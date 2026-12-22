import { describe, expect, it } from 'vitest';
import { checkAgentAnswer } from '../../src/agents/answer.js';
import type { Ticket } from '../../src/types.js';

const join = (...parts: string[]) => parts.join('');

const question: Ticket = {
  id: '2027-03-02-webhook-retries',
  title: 'webhook retries',
  question: 'Retry failed webhooks three or five times?',
  options: ['Three', 'Five'],
  recommendation: 0,
  kind: 'architecture',
  priority: 'blocking',
  decider: 'cto',
  because: 'tech-lead decides architecture, and cto answers first for priya',
  askedBy: 'alex',
  askedAt: '2027-03-02T10:13:41.000Z',
  transport: 'agent',
};

const at = '2027-03-02T10:14:03.000Z';
const reason = 'ADR 7 caps retries at three, and the provider deduplicates for 24 hours.';

function check(response: Record<string, unknown>, ticket = question) {
  return checkAgentAnswer(ticket, response, { by: 'cto', at });
}

function refused(response: Record<string, unknown>, ticket = question) {
  const result = check(response, ticket);
  return result.ok ? [] : result.messages;
}

describe('checkAgentAnswer', () => {
  it('keeps an option counted from 1 on the wire as a zero-based index', () => {
    expect(check({ option: 1, confidence: 0.85, reason, model: 'model-a' })).toEqual({
      ok: true,
      answer: { by: 'cto', option: 0, confidence: 0.85, reason, model: 'model-a', at },
    });
  });

  it('keeps an answer in its own words to a question without options', () => {
    const open = { ...question, options: undefined, recommendation: undefined };
    expect(check({ text: 'Retry four times', confidence: 1, reason }, open)).toEqual({
      ok: true,
      answer: { by: 'cto', text: 'Retry four times', confidence: 1, reason, at },
    });
  });

  it('keeps an escalation with no answer, and with the answer the agent leans to', () => {
    expect(check({ escalate: true, confidence: 0.3, reason })).toEqual({
      ok: true,
      answer: { by: 'cto', escalate: true, confidence: 0.3, reason, at },
    });
    expect(check({ option: 2, escalate: true, confidence: 0.4, reason })).toEqual({
      ok: true,
      answer: { by: 'cto', option: 1, escalate: true, confidence: 0.4, reason, at },
    });
  });

  it.each([0, 3, 1.5, -1])('refuses option %s, which the question does not have', (option) => {
    expect(refused({ option, confidence: 0.9, reason })).toEqual([
      `option: there is no option ${option}. Give a number from 1 to 2, or answer with text.`,
    ]);
  });

  it('refuses an option and a text together', () => {
    expect(refused({ option: 1, text: 'Three', confidence: 0.9, reason })).toEqual([
      'option, text: give one of them, not both.',
    ]);
  });

  it('refuses an answer with neither an option nor a text unless it escalates', () => {
    expect(refused({ confidence: 0.9, reason })).toEqual([
      'option: required unless you escalate. Give an option number, or answer with text.',
    ]);
    expect(refused({ text: '  ', confidence: 0.9, reason })).toEqual([
      'option: required unless you escalate. Give an option number, or answer with text.',
    ]);
  });

  it.each([-0.1, 1.1, Number.NaN, '0.9', undefined])('refuses confidence %s', (confidence) => {
    expect(refused({ option: 1, confidence, reason })).toEqual(['confidence: give a number from 0 to 1.']);
  });

  it.each([undefined, '', ' '])('refuses a missing reason, such as %j', (missing) => {
    expect(refused({ option: 1, confidence: 0.9, reason: missing })).toEqual([
      'reason: required. Say in one sentence why you chose this answer.',
    ]);
  });

  it.each([
    ['option', { option: '1' }],
    ['text', { text: 3 }],
    ['model', { option: 1, model: 4 }],
    ['escalate', { option: 1, escalate: 'yes' }],
  ])('refuses %s of the wrong type', (field, fields) => {
    const kind = field === 'escalate' ? 'true or false' : field === 'option' ? 'a number' : 'text';
    expect(refused({ confidence: 0.9, reason, ...fields })).toContain(`${field}: give ${kind}.`);
  });

  it.each([
    ['text', { text: join('Use the key ', 'gh', 'p_', 'a1B2'.repeat(9)) }, 13],
    ['reason', { option: 1, reason: join('The token ', 'xo', 'xb-', '1234567890-', 'a1B2'.repeat(6)) }, 11],
    ['model', { option: 1, model: join('sk', '-ant-', 'api03-', 'a1B2_-'.repeat(6)) }, 1],
  ])('refuses what looks like a secret in the %s', (field, fields, character) => {
    expect(refused({ confidence: 0.9, reason, ...fields })).toEqual([
      `${field}: what looks like a secret starts at character ${character}.`,
    ]);
  });

  it('names every problem of one answer at once', () => {
    expect(refused({ option: 9, confidence: 2 })).toEqual([
      'option: there is no option 9. Give a number from 1 to 2, or answer with text.',
      'confidence: give a number from 0 to 1.',
      'reason: required. Say in one sentence why you chose this answer.',
    ]);
  });
});
