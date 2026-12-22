import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stateDir, TicketStore } from '../../src/state.js';
import type { AskRequest } from '../../src/types.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const DECIDED = '2027-01-12T10:24:10Z';
const REOPENED = '2027-03-02T09:00:00Z';
const ANSWERED = '2027-03-02T11:15:00Z';
const OLD = '2027-01-12-guest-checkout';
const NEW = '2027-03-02-guest-checkout';
const ME = 'priya-patel';

const reopening: AskRequest = {
  question: 'Should guests be able to check out without an account, now that we sell to consumers?',
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  context: 'Consumers leave at the sign-up form. The account rule was set when we sold to businesses only.',
  supersedes: OLD,
  askedBy: 'claude-code',
};

describe('Engine.ask, reopening a decision', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  async function decideGuestCheckout(): Promise<void> {
    await repo.engine(fakeClock(DECIDED)).record({
      question: 'Should guests be able to check out without an account?',
      decision: 'No, account required.',
      title: 'guest checkout',
    });
  }

  function decisionFiles(): string[] {
    const dir = join(repo.root, 'decisions', '2027', '01');
    return existsSync(dir) ? readdirSync(dir) : [];
  }

  it('marks the old decision superseded only once a person answers the question that reopens it', async () => {
    repo = engineRepo();
    await decideGuestCheckout();

    const asked = await repo.engine(fakeClock(REOPENED)).ask(reopening);

    expect(asked).toMatchObject({ status: 'assumed', decision: { id: NEW, supersedes: OLD } });
    expect(readDecision(repo.root, OLD)).toMatchObject({ status: 'decided' });
    expect(readDecision(repo.root, OLD)).not.toHaveProperty('supersededBy');

    await repo.engine(fakeClock(ANSWERED)).answer(NEW, { option: 0, by: ME });

    expect(readDecision(repo.root, NEW)).toMatchObject({ status: 'decided', decidedBy: ME, supersedes: OLD });
    expect(readDecision(repo.root, OLD)).toMatchObject({ status: 'superseded', supersededBy: NEW });
    const again = await repo.engine(fakeClock(ANSWERED)).ask({ ...reopening, supersedes: undefined });
    expect(again).toMatchObject({ status: 'review_existing', related: [{ id: NEW }] });
  });

  it('refuses to reopen an assumption that still waits for its decider', async () => {
    repo = engineRepo();
    await repo.engine(fakeClock(DECIDED)).ask({
      question: 'Should guests be able to check out without an account?',
      title: 'guest checkout',
      options: ['Yes, email only', 'No, account required'],
      recommendation: 0,
    });

    expect(await repo.engine(fakeClock(REOPENED)).ask(reopening)).toEqual({
      status: 'refused',
      reason: 'invalid',
      messages: [
        `supersedes: ${OLD} still waits for ${ME}. Call check_decision with that ticket instead of reopening it.`,
      ],
      next: 'Fix what the messages name, then ask again.',
      openFollowUps: [],
    });
    expect(decisionFiles()).toEqual([`${OLD}.md`]);
    expect((await new TicketStore(await stateDir(repo.root)).list()).map(({ id }) => id)).toEqual([OLD]);
  });

  it('refuses to reopen a decision that does not exist or was already superseded', async () => {
    repo = engineRepo();
    repo.write(
      'decisions/2027/01/2027-01-05-search-engine.md',
      '---\nquestion: Which search engine do we use?\ndecision: Postgres full-text search.\n' +
        'status: superseded\nsuperseded_by: 2027-02-01-search-engine\n---\n',
    );
    const engine = repo.engine(fakeClock(REOPENED));
    const refusal = (message: string) => ({
      status: 'refused',
      reason: 'invalid',
      messages: [message],
      next: 'Fix what the messages name, then ask again.',
      openFollowUps: [],
    });

    for (const id of ['2027-01-12-unknown', '../../decisions/2027-01-05-search-engine']) {
      expect(await engine.ask({ ...reopening, supersedes: id })).toEqual(
        refusal(`supersedes: there is no decision ${id}. Give the id of the decision this question reopens.`),
      );
    }
    expect(await engine.ask({ ...reopening, supersedes: '2027-01-05-search-engine' })).toEqual(
      refusal('supersedes: 2027-01-05-search-engine is already superseded. Reopen the decision that replaced it.'),
    );
    expect(decisionFiles()).toEqual(['2027-01-05-search-engine.md']);
    expect(await new TicketStore(await stateDir(repo.root)).list()).toEqual([]);
  });
});
