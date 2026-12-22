import { afterEach, describe, expect, it } from 'vitest';
import { type AskRequest} from '../../src/types.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ASKED = '2027-01-12T10:09:41Z';
const ANSWERED = '2027-01-12T10:24:10Z';
const FIXED = '2027-01-13T09:00:00Z';
const REOPENED = '2027-03-02T09:00:00Z';
const ID = '2027-01-12-guest-checkout';
const NEWER = '2027-03-02-guest-checkout';
const ME = 'priya-patel';

const guestCheckout: AskRequest = {
  question: 'Should guests be able to check out without an account?',
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  askedBy: 'claude-code',
};

describe('Engine.check', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  async function overturn(): Promise<void> {
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);
    await repo.engine(fakeClock(ANSWERED)).answer(ID, { option: 1, by: ME });
  }

  it('lists an open follow-up in every result until check closes it with resolve', async () => {
    repo = engineRepo();
    await overturn();
    const engine = repo.engine(fakeClock(FIXED));
    const overturned = readDecision(repo.root, ID);

    expect(await engine.check()).toMatchObject({ status: 'open', tickets: [], openFollowUps: [overturned] });
    expect(await engine.check({ ticket: ID })).toMatchObject({ status: 'decided', openFollowUps: [overturned] });

    const resolved = await engine.check({ ticket: ID, resolve: true });

    expect(readDecision(repo.root, ID)).toMatchObject({ overturned: true, followUp: 'done' });
    expect(resolved).toEqual({
      status: 'decided',
      decision: readDecision(repo.root, ID),
      next: `Follow this decision. It is recorded in decisions/2027/01/${ID}.md.`,
      openFollowUps: [],
    });
    expect(await engine.check({ ticket: ID, resolve: true })).toMatchObject({ status: 'decided', openFollowUps: [] });
    expect(await engine.find({ topic: 'guest checkout' })).toMatchObject({ openFollowUps: [] });
  });

  it('returns a question as pending, assumed or decided, and refuses a ticket it does not know', async () => {
    repo = engineRepo();
    const ask = repo.engine(fakeClock(ASKED));
    await ask.ask({ ...guestCheckout, recommendation: undefined });
    await ask.ask({ ...guestCheckout, title: 'guest order history', confirmNew: true });
    const engine = repo.engine(fakeClock(ANSWERED));

    expect(await engine.check({ ticket: ID })).toMatchObject({
      status: 'pending',
      ticket: { id: ID, decider: ME },
      route: { decider: { key: ME } },
      next: 'Work on something else and call check_decision with this ticket later.',
    });
    expect(await engine.check({ ticket: '2027-01-12-guest-order-history' })).toMatchObject({
      status: 'assumed',
      decision: { decision: 'Yes, email only', awaiting: ME },
      next: 'Proceed on your recommendation. A different answer will come back as an open follow-up.',
    });
    await engine.answer(ID, { option: 1, by: ME });
    expect(await engine.check({ ticket: ID })).toMatchObject({ status: 'decided', decision: { chosen: 1 } });
    for (const id of ['2027-01-12-unknown', '../../decisions/2027-01-12-guest-checkout']) {
      expect(await engine.check({ ticket: id })).toEqual({
        status: 'refused',
        reason: 'invalid',
        messages: [`ticket: there is no question ${id}. Call check_decision without a ticket to list the open ones.`],
        next: 'Fix what the messages name, then ask again.',
        openFollowUps: [],
      });
    }
  });

  it('waits for an answer as long as asked, and no longer than 50 seconds', async () => {
    repo = engineRepo();
    const ask = repo.engine(fakeClock(ASKED));
    await ask.ask({ ...guestCheckout, recommendation: undefined });
    await ask.ask({ ...guestCheckout, title: 'guest gift cards', recommendation: undefined, confirmNew: true });
    const answered = fakeClock(ANSWERED, async (elapsed) => {
      if (elapsed === 6000) await repo.engine(fakeClock('2027-01-12T10:24:16Z')).answer(ID, { option: 0, by: ME });
    });
    const unanswered = fakeClock(ANSWERED);

    expect(await repo.engine(answered).check({ ticket: ID, waitSeconds: 10 })).toMatchObject({ status: 'decided' });
    expect(answered.slept).toEqual([2000, 2000, 2000]);
    const pending = await repo.engine(unanswered).check({ ticket: '2027-01-12-guest-gift-cards', waitSeconds: 120 });
    expect(pending).toMatchObject({ status: 'pending' });
    expect(unanswered.slept.reduce((sum, ms) => sum + ms, 0)).toBe(50_000);
  });

  it('follows a reopened decision to the one that replaced it, stopping at a missing or repeated id', async () => {
    repo = engineRepo();
    const { question } = guestCheckout;
    await repo.engine(fakeClock(ASKED)).record({ question, decision: 'No.', title: 'guest checkout' });
    const reopening = { ...guestCheckout, question: `${question} We sell to consumers now.`, supersedes: ID };
    await repo.engine(fakeClock(REOPENED)).ask(reopening);
    await repo.engine(fakeClock(REOPENED)).answer(NEWER, { option: 0, by: ME });
    const superseded = (by: string) =>
      `---\nquestion: Which search engine?\ndecision: Postgres.\nstatus: superseded\nsuperseded_by: ${by}\n---\n`;
    repo.write('decisions/2027-02-01-search-a.md', superseded('2027-02-02-missing'));
    repo.write('decisions/2027-02-03-search-b.md', superseded('2027-02-04-search-c'));
    repo.write('decisions/2027-02-04-search-c.md', superseded('2027-02-03-search-b'));
    const engine = repo.engine(fakeClock(REOPENED));

    expect(await engine.check({ ticket: ID })).toMatchObject({
      status: 'decided',
      decision: { id: NEWER, status: 'decided', decision: 'Yes, email only', supersedes: ID },
      next: `Follow this decision. It is recorded in decisions/2027/03/${NEWER}.md.`,
    });
    const missing = await engine.check({ ticket: '2027-02-01-search-a' });
    expect(missing).toMatchObject({ decision: { id: '2027-02-01-search-a' } });
    const repeated = await engine.check({ ticket: '2027-02-03-search-b' });
    expect(repeated).toMatchObject({ decision: { id: '2027-02-04-search-c' } });
  });
});
