import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stateDir, TicketStore } from '../../src/state.js';
import type { AskRequest, Related } from '../../src/types.js';
import { engineRepo, fakeClock, isolateFromGit } from './repo.js';

isolateFromGit();

const ASKED = '2027-01-12T10:09:41Z';
const LATER = '2027-01-14T08:30:00Z';
const ID = '2027-01-12-guest-checkout';
const QUESTION = 'Should guests be able to check out without an account?';
const REVIEW =
  'These may already answer your question. Use one, or call ask_decider again with confirm_new: true.';
const example = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'example.yml'), 'utf8');

const guestCheckout: AskRequest = {
  question: QUESTION,
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  kind: 'scope',
  paths: ['app/checkout/cart.rb'],
  askedBy: 'claude-code',
};

const orderHistory: AskRequest = {
  question: 'Do guests need an account to see their order history?',
  title: 'guest order history',
  options: ['Yes', 'No, a link by email is enough'],
  recommendation: 1,
  askedBy: 'codex',
};

describe('Engine.ask, the ask-once guard', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  async function openTickets(): Promise<string[]> {
    return (await new TicketStore(await stateDir(repo.root)).list()).map(({ id }) => id);
  }

  function decisionFiles(): string[] {
    const dir = join(repo.root, 'decisions', '2027', '01');
    return existsSync(dir) ? readdirSync(dir) : [];
  }

  async function events(): Promise<Array<Record<string, string>>> {
    const log = readFileSync(join(await stateDir(repo.root), 'events.jsonl'), 'utf8');
    return log.trim().split('\n').map((line) => JSON.parse(line));
  }

  it.each<[string, AskRequest, Related]>([
    [
      'an assumption',
      guestCheckout,
      {
        id: ID,
        state: 'assumed',
        question: QUESTION,
        decision: 'Yes, email only',
        decidedBy: 'agent',
        decidedAt: ASKED,
        file: `decisions/2027/01/${ID}.md`,
        reviewDue: false,
        score: 2,
      },
    ],
    [
      'an open question',
      { ...guestCheckout, recommendation: undefined },
      { id: ID, state: 'open', question: QUESTION, score: 2 },
    ],
  ])(
    'shows %s that shares two words with the new question instead of delivering it, until it is confirmed as new',
    async (_, first, related) => {
      repo = engineRepo();
      await repo.engine(fakeClock(ASKED)).ask(first);
      const before = { tickets: await openTickets(), files: decisionFiles(), events: (await events()).length };
      const engine = repo.engine(fakeClock(LATER));

      expect(await engine.ask(orderHistory)).toEqual({
        status: 'review_existing',
        related: [related],
        next: REVIEW,
        openFollowUps: [],
      });
      expect(await openTickets()).toEqual(before.tickets);
      expect(decisionFiles()).toEqual(before.files);
      expect((await events()).slice(before.events)).toEqual([
        {
          at: LATER,
          event: 'guard_hit',
          id: ID,
          priority: 'can-wait',
          asked_by: 'codex',
          match_state: related.state,
          match_asked_by: 'claude-code',
        },
      ]);

      const confirmed = await engine.ask({ ...orderHistory, confirmNew: true });
      expect(confirmed).toMatchObject({ status: 'assumed', decision: { id: '2027-01-14-guest-order-history' } });
      expect(await openTickets()).toEqual([...before.tickets, '2027-01-14-guest-order-history']);
    },
  );

  it('shows an open question on the same kind and area even with no words in common', async () => {
    repo = engineRepo(example);
    await repo.engine(fakeClock(ASKED)).ask({ ...guestCheckout, recommendation: undefined });
    const payments: AskRequest = {
      question: 'Which payment methods do we offer at the till?',
      kind: 'scope',
      paths: ['app/checkout/payment.rb'],
    };

    expect(await repo.engine(fakeClock(LATER)).ask(payments)).toEqual({
      status: 'review_existing',
      related: [{ id: ID, state: 'open', question: QUESTION, score: 4 }],
      next: REVIEW,
      openFollowUps: [],
    });
  });
});
