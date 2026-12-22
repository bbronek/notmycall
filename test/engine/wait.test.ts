import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import type { AskRequest } from '../../src/types.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const START = '2027-01-12T10:09:41Z';
const ID = '2027-01-12-guest-checkout';
const ME = 'priya-patel';
const STOP_DEPENDENT_WORK = text('next.pending_blocking');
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

describe('Engine.ask, waiting inside the call', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  it('returns pending after the configured wait when nobody answers a blocking question', async () => {
    repo = engineRepo(example.replace('blocking: { wait: 45s', 'blocking: { wait: 5s'));
    const clock = fakeClock(START);
    const engine = repo.engine(clock);

    expect(await engine.ask(guestCheckout)).toMatchObject({
      status: 'pending',
      ticket: { id: ID, decider: 'priya', priority: 'blocking' },
      next: STOP_DEPENDENT_WORK,
    });
    expect(clock.slept).toEqual([2000, 2000, 1000]);
    expect(await engine.check()).toMatchObject({ tickets: [{ id: ID }] });
  });

  it('never waits inside the call for a can-wait question, even where the config sets a wait', async () => {
    repo = engineRepo(example.replace('blocking: { wait: 45s', 'can-wait: { wait: 10s }\n  blocking: { wait: 45s'));
    const clock = fakeClock(START);
    const request = { ...guestCheckout, recommendation: undefined, priority: 'can-wait' as const };

    expect(await repo.engine(clock).ask(request)).toMatchObject({
      status: 'pending',
      next: 'Work on something else and call check_decision with this ticket later.',
    });
    expect(clock.slept).toEqual([]);
  });

  it('returns the decision when the decider answers from the inbox during the wait', async () => {
    repo = engineRepo();
    const clock = fakeClock(START, async (elapsed) => {
      if (elapsed === 10_000) await repo.engine(fakeClock('2027-01-12T10:09:51Z')).answer(ID, { option: 1, by: ME });
    });

    const result = await repo.engine(clock).ask(guestCheckout);

    const written = readDecision(repo.root, ID);
    expect(written).toMatchObject({ status: 'decided', decision: 'No, account required', decidedBy: ME, via: 'inbox' });
    expect(written).not.toHaveProperty('overturned');
    expect(result).toEqual({
      status: 'decided',
      decision: written,
      next: `Follow this decision. It is recorded in decisions/2027/01/${ID}.md.`,
      openFollowUps: [],
    });
    expect(clock.slept.reduce((sum, ms) => sum + ms, 0)).toBe(10_000);
  });
});
