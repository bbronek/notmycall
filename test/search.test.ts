import { describe, expect, it } from 'vitest';
import { findRelated, tokenize } from '../src/search.js';
import type { SearchQuery } from '../src/search.js';
import type { Decision, Ticket } from '../src/types.js';

const NOW = new Date('2027-02-01T09:00:00Z');

const GUEST_CHECKOUT: Decision = {
  id: '2027-01-12-guest-checkout',
  status: 'decided',
  question: 'Should guests be able to check out without an account?',
  decision: 'No, account required.',
  note: 'B2B only, we need the VAT ID.',
  decidedBy: 'priya',
  decidedAt: '2027-01-12T10:24:10Z',
  via: 'slack-reaction',
  kind: 'scope',
  areas: ['checkout'],
  paths: ['app/checkout/cart.rb'],
  file: 'decisions/2027-01-12-guest-checkout.md',
};

function ticket(id: string, question: string, fields: Partial<Ticket> = {}): Ticket {
  return {
    id,
    question,
    priority: 'can-wait',
    decider: 'priya',
    because: 'product decides scope, and priya owns checkout',
    askedAt: '2027-01-20T09:00:00Z',
    transport: 'local',
    ...fields,
  };
}

const query = (text: string, fields: Partial<SearchQuery> = {}): SearchQuery => ({
  text,
  minSharedTokens: 2,
  now: NOW,
  ...fields,
});

describe('tokenize', () => {
  it('lowercases the text and drops stop words and punctuation', () => {
    expect(tokenize('Should guests be able to check out without an account?')).toEqual([
      'guest',
      'able',
      'check',
      'out',
      'without',
      'account',
    ]);
  });

  it('strips the suffixes s, es, ed and ing', () => {
    expect(tokenize('accounts boxes required searching')).toEqual(['account', 'box', 'requir', 'search']);
  });

  it('drops an apostrophe without splitting the word, and reads letters of any script', () => {
    expect(tokenize('Can the user’s zamówienie or 注文 change?')).toEqual(['user', 'zamówienie', '注文', 'change']);
  });
});

describe('findRelated', () => {
  it('relates a question that shares two words with a decision, and not one that shares one', () => {
    expect(findRelated([GUEST_CHECKOUT], query('Must guests have an account?'), 5)).toEqual([
      {
        id: '2027-01-12-guest-checkout',
        state: 'decided',
        question: 'Should guests be able to check out without an account?',
        decision: 'No, account required.',
        note: GUEST_CHECKOUT.note,
        decidedBy: 'priya',
        decidedAt: GUEST_CHECKOUT.decidedAt,
        file: 'decisions/2027-01-12-guest-checkout.md',
        reviewDue: false,
        score: 2,
      },
    ]);
    expect(findRelated([GUEST_CHECKOUT], query('Must guests pay by card?'), 5)).toEqual([]);
  });

  it.each([
    ['the same kind only', { kind: 'scope' }],
    ['the same area only', { area: 'checkout' }],
    ['the same area and another kind', { kind: 'pricing', area: 'checkout' }],
  ])('does not relate a question with no words in common and %s', (_, fields) => {
    expect(findRelated([GUEST_CHECKOUT], query('May shoppers buy anonymously?', fields), 5)).toEqual([]);
  });

  it('scores the shared words, the same kind, the same area and each equal path', () => {
    const paths = ['app/checkout/cart.rb', 'app/checkout/payment.rb'];
    const account = query('Must guests have an account?', { kind: 'scope', area: 'checkout', paths });
    expect(findRelated([GUEST_CHECKOUT], account, 5).map(({ score }) => score)).toEqual([2 + 2 + 2 + 1]);
  });

  it('matches a path written with Windows separators', () => {
    const paths = ['app\\checkout\\cart.rb'];
    const [related] = findRelated([GUEST_CHECKOUT], query('Must guests have an account?', { paths }), 5);
    expect(related?.score).toBe(3);
  });

  it('returns the highest scores up to the limit, newest first on a tie', () => {
    const items = [
      { ...GUEST_CHECKOUT, id: 'older', decidedAt: '2027-01-10T08:00:00Z' },
      { ...GUEST_CHECKOUT, id: 'newer', decidedAt: '2027-01-11T08:00:00Z' },
      { ...GUEST_CHECKOUT, id: 'oldest', decidedAt: '2027-01-09T08:00:00Z' },
      ticket('open', 'Can guests check out with only an email account?'),
      { ...GUEST_CHECKOUT, id: 'earliest', decidedAt: '2027-01-01T08:00:00Z' },
    ];
    const related = findRelated(items, query('Must guests have an account?', { kind: 'scope' }), 4);
    expect(related.map(({ id, score }) => [id, score])).toEqual([
      ['newer', 4],
      ['older', 4],
      ['oldest', 4],
      ['earliest', 4],
    ]);
  });

  it('leaves out superseded decisions and finds open tickets', () => {
    const items = [
      { ...GUEST_CHECKOUT, status: 'superseded' as const, supersededBy: '2027-01-20-guest-checkout' },
      ticket('2027-01-20-guest-checkout', 'Can guests check out with only an email account?'),
    ];
    expect(findRelated(items, query('Must guests have an account?'), 5)).toEqual([
      {
        id: '2027-01-20-guest-checkout',
        state: 'open',
        question: 'Can guests check out with only an email account?',
        score: 2,
      },
    ]);
  });

  it('flags a decision whose review date has passed', () => {
    const items = [
      { ...GUEST_CHECKOUT, id: 'due', reviewAfter: '2027-01-31' },
      { ...GUEST_CHECKOUT, id: 'due-today', reviewAfter: '2027-02-01' },
    ];
    const related = findRelated(items, query('Must guests have an account?'), 5);
    expect(related.map(({ id, reviewDue }) => [id, reviewDue])).toEqual([
      ['due', true],
      ['due-today', false],
    ]);
  });
});
