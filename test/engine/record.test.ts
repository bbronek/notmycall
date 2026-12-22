import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RecordRequest } from '../../src/engine.js';
import { stateDir, TicketStore } from '../../src/state.js';
import type { AskRequest } from '../../src/types.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ASKED = '2027-01-12T10:09:41Z';
const SAID = '2027-01-14T08:30:00Z';
const ID = '2027-01-12-guest-checkout';
const HISTORY_ID = '2027-01-14-guests-need-account-see-their-order';
const ME = 'priya-patel';
const example = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'example.yml'), 'utf8');

const guestCheckout: RecordRequest = {
  question: 'Should guests be able to check out without an account?',
  decision: 'No, account required.',
  title: 'guest checkout',
  context: 'Priya said so in the planning chat: B2B only, we need the VAT ID.',
  kind: 'scope',
  paths: ['app/checkout/cart.rb'],
  askedBy: 'claude-code',
};

describe('Engine.record', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  async function openTickets() {
    return new TicketStore(await stateDir(repo.root)).list();
  }

  function decisionFiles(): string[] {
    const dir = join(repo.root, 'decisions', '2027', '01');
    return existsSync(dir) ? readdirSync(dir) : [];
  }

  async function events(): Promise<Array<Record<string, string>>> {
    const log = readFileSync(join(await stateDir(repo.root), 'events.jsonl'), 'utf8');
    return log.trim().split('\n').map((line) => JSON.parse(line));
  }

  it('writes a decision given in chat as decided by the one person listed, via chat', async () => {
    repo = engineRepo();
    const result = await repo.engine(fakeClock(ASKED)).record(guestCheckout);

    const written = readDecision(repo.root, ID);
    expect(written).toStrictEqual({
      id: ID,
      status: 'decided',
      title: 'guest checkout',
      question: 'Should guests be able to check out without an account?',
      decision: 'No, account required.',
      context: 'Priya said so in the planning chat: B2B only, we need the VAT ID.',
      kind: 'scope',
      paths: ['app/checkout/cart.rb'],
      decidedBy: ME,
      via: 'chat',
      askedBy: 'claude-code',
      decidedAt: ASKED,
      file: `decisions/2027/01/${ID}.md`,
    });
    expect(result).toEqual({
      status: 'recorded',
      decision: written,
      next: `Recorded in decisions/2027/01/${ID}.md.`,
      openFollowUps: [],
    });
    expect(await openTickets()).toEqual([]);
    expect(await events()).toEqual([
      { at: ASKED, event: 'recorded', id: ID, asked_by: 'claude-code', decider: ME },
    ]);
  });

  it('requires said_by when NOTMYCALL.yml lists several people, and takes only a listed person', async () => {
    repo = engineRepo(example);
    const engine = repo.engine(fakeClock(ASKED));
    const request = { ...guestCheckout, paths: ['app\\checkout\\cart.rb'] };

    expect(await engine.record(request)).toEqual({
      status: 'refused',
      reason: 'invalid',
      messages: ['said_by: required when several people are listed. Name the one who decided: priya, sam, alex.'],
      next: 'Fix what the messages name, then ask again.',
      openFollowUps: [],
    });
    expect(await engine.record({ ...request, saidBy: 'samm' })).toMatchObject({
      status: 'refused',
      messages: ['said_by: unknown person samm. Name one of priya, sam, alex.'],
    });
    expect(decisionFiles()).toEqual([]);

    expect(await engine.record({ ...request, saidBy: 'sam' })).toMatchObject({ status: 'recorded' });
    expect(readDecision(repo.root, ID)).toMatchObject({
      decidedBy: 'sam',
      via: 'chat',
      areas: ['checkout'],
      paths: ['app/checkout/cart.rb'],
    });
  });

  it('returns the related decisions instead of recording, until the decision is confirmed as new', async () => {
    repo = engineRepo();
    const asked: AskRequest = {
      question: 'Should guests be able to check out without an account?',
      title: 'guest checkout',
      options: ['Yes, email only', 'No, account required'],
      recommendation: 0,
    };
    await repo.engine(fakeClock(ASKED)).ask(asked);
    const engine = repo.engine(fakeClock(SAID));
    const history: RecordRequest = {
      question: 'Do guests need an account to see their order history?',
      decision: 'No, a link by email is enough.',
      askedBy: 'codex',
    };

    expect(await engine.record(history)).toEqual({
      status: 'review_existing',
      related: [
        {
          id: ID,
          state: 'assumed',
          question: 'Should guests be able to check out without an account?',
          decision: 'Yes, email only',
          decidedBy: 'agent',
          decidedAt: ASKED,
          file: `decisions/2027/01/${ID}.md`,
          reviewDue: false,
          score: 2,
        },
      ],
      next: 'These may already record this decision. If none does, call record_decision again with confirm_new: true.',
      openFollowUps: [],
    });
    expect(decisionFiles()).toEqual([`${ID}.md`]);
    expect((await events()).at(-1)).toEqual({
      at: SAID,
      event: 'guard_hit',
      id: ID,
      asked_by: 'codex',
      match_state: 'assumed',
      match_asked_by: 'agent',
    });

    const recorded = await engine.record({ ...history, confirmNew: true });
    expect(recorded).toMatchObject({ status: 'recorded', decision: { id: HISTORY_ID } });
    const followUp = await engine.ask({ question: 'Can guests see their order history without signing in?' });
    expect(followUp).toMatchObject({
      status: 'review_existing',
      related: [{ id: HISTORY_ID, state: 'decided', decidedBy: ME }, { id: ID }],
    });
  });

  it('refuses a decision it cannot write down as given, naming every problem', async () => {
    repo = engineRepo();
    const engine = repo.engine(fakeClock(ASKED));

    expect(
      await engine.record({ question: 'x'.repeat(501), decision: ' ', title: 'checkout', context: 'y'.repeat(2501) }),
    ).toEqual({
      status: 'refused',
      reason: 'invalid',
      messages: [
        'question: 501 characters, more than 500. Shorten it.',
        'decision: required. Write down what the person decided.',
        'title: use 2 to 5 words, such as guest checkout.',
        'context: 2501 characters, more than 2500. Shorten it.',
      ],
      next: 'Fix what the messages name, then ask again.',
      openFollowUps: [],
    });
    expect(await engine.record({ question: '', decision: 'Yes' })).toMatchObject({
      messages: ['question: required. Write the question this decision answers in one sentence.'],
    });
    expect(decisionFiles()).toEqual([]);
    expect(await openTickets()).toEqual([]);
  });
});
