import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stateDir, TicketStore } from '../../src/state.js';
import type { AskRequest } from '../../src/types.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ASKED = '2027-01-12T10:09:41Z';
const ALMOST_A_DAY = '2027-01-13T10:09:40Z';
const A_DAY = '2027-01-13T10:09:41Z';
const ID = '2027-01-12-guest-checkout';
const example = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'example.yml'), 'utf8');

const guestCheckout: AskRequest = {
  question: 'Should guests be able to check out without an account?',
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  kind: 'scope',
  paths: ['app/checkout/cart.rb'],
  priority: 'blocking',
  askedBy: 'claude-code',
};

const annualPrice: AskRequest = {
  question: 'Should the annual plan show its price per month?',
  title: 'annual plan price',
  options: ['Per month', 'Per year'],
  recommendation: 0,
  kind: 'pricing',
  priority: 'blocking',
};

const refundProvider: AskRequest = {
  question: 'Which payment provider should handle refunds?',
  title: 'refund provider',
  options: ['Stripe', 'Adyen'],
  priority: 'blocking',
};

describe('Engine, when nobody answers', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    vi.restoreAllMocks();
    repo.remove();
  });

  it('assumes the recommendation of a blocking question once fallback.after has passed, marked timed out', async () => {
    repo = engineRepo(example);
    for (const request of [guestCheckout, annualPrice, refundProvider]) {
      expect(await repo.engine(fakeClock(ASKED)).ask(request)).toMatchObject({ status: 'pending' });
    }
    const ids = [ID, '2027-01-12-annual-plan-price', '2027-01-12-refund-provider'];

    for (const ticket of ids) {
      expect(await repo.engine(fakeClock(ALMOST_A_DAY)).check({ ticket })).toMatchObject({ status: 'pending' });
    }
    const results = [];
    for (const ticket of ids) results.push(await repo.engine(fakeClock(A_DAY)).check({ ticket }));

    const written = readDecision(repo.root, ID);
    expect(written).toMatchObject({
      status: 'assumed',
      decision: 'Yes, email only',
      assumed: 0,
      timedOut: true,
      awaiting: 'priya',
      priority: 'blocking',
      decidedBy: 'agent',
      via: 'agent',
      decidedAt: ASKED,
    });
    expect(results).toMatchObject([
      {
        status: 'assumed',
        decision: written,
        next: 'Proceed on your recommendation. A different answer will come back as an open follow-up.',
      },
      { status: 'pending', ticket: { id: ids[1] } },
      { status: 'pending', ticket: { id: ids[2] } },
    ]);
    const open = await new TicketStore(await stateDir(repo.root)).list();
    expect(open.map(({ id }) => id).sort()).toEqual([...ids].sort());
    const log = readFileSync(join(await stateDir(repo.root), 'events.jsonl'), 'utf8').trim().split('\n');
    expect(log.map((line) => JSON.parse(line)).filter(({ event }) => event === 'assumed')).toEqual([
      { at: A_DAY, event: 'assumed', id: ID, priority: 'blocking', asked_by: 'claude-code', decider: 'priya' },
    ]);
  });

  it('keeps a timed-out assumption open to the decider, whose answer may overturn it', async () => {
    repo = engineRepo(example);
    const urgent = { ...guestCheckout, priority: 'urgent' as const, whyUrgent: 'Guests cannot pay right now.' };
    await repo.engine(fakeClock(ASKED)).ask(urgent);
    await repo.engine(fakeClock(A_DAY)).sync();
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'assumed', timedOut: true });

    await repo.engine(fakeClock(A_DAY)).answer(ID, { option: 1, by: 'priya' });

    expect(readDecision(repo.root, ID)).toMatchObject({
      status: 'decided',
      chosen: 1,
      timedOut: true,
      overturned: true,
      followUp: 'open',
    });
  });

  it('measures an answer against the timed-out assumption written while it was being recorded', async () => {
    repo = engineRepo(example);
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);
    const get = TicketStore.prototype.get;
    vi.spyOn(TicketStore.prototype, 'get').mockImplementationOnce(async function (this: TicketStore, id: string) {
      await repo.engine(fakeClock(A_DAY)).check({ ticket: id });
      return get.call(this, id);
    });

    await repo.engine(fakeClock(A_DAY)).answer(ID, { option: 1, by: 'priya' });

    expect(readDecision(repo.root, ID)).toMatchObject({
      status: 'decided',
      chosen: 1,
      assumed: 0,
      timedOut: true,
      overturned: true,
      followUp: 'open',
    });
  });

  it('records one timed-out assumption when several calls reach the fallback at once', async () => {
    repo = engineRepo(example);
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);

    const calls = Array.from({ length: 6 }, () => repo.engine(fakeClock(A_DAY)).check({ ticket: ID }));

    for (const result of await Promise.all(calls)) {
      expect(result).toMatchObject({ status: 'assumed', decision: { id: ID, timedOut: true } });
    }
    const log = readFileSync(join(await stateDir(repo.root), 'events.jsonl'), 'utf8').trim().split('\n');
    expect(log.filter((line) => JSON.parse(line).event === 'assumed')).toHaveLength(1);
  });

  it('keeps waiting for a person where the fallback mode is wait', async () => {
    repo = engineRepo(example.replace('mode: assume', 'mode: wait'));
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);

    expect(await repo.engine(fakeClock('2027-02-12T10:09:41Z')).check({ ticket: ID })).toMatchObject({
      status: 'pending',
    });
  });
});
