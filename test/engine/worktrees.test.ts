import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stateDir } from '../../src/state.js';
import { writeLocalAnswer } from '../../src/transports/local.js';
import type { AskRequest } from '../../src/types.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ASKED = '2027-01-12T10:09:41Z';
const ANSWERED = '2027-01-12T10:24:10Z';
const NEXT_SESSION = '2027-01-12T14:02:00Z';
const ID = '2027-01-12-guest-checkout';
const ME = 'priya-patel';
const TOPIC = 'guest checkout without account';

const guestCheckout: AskRequest = {
  question: 'Should guests be able to check out without an account?',
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  kind: 'scope',
  paths: ['app/checkout/cart.rb'],
};

describe('Engine across worktrees', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  function worktree(name: string): string {
    repo.git('worktree', 'add', '--quiet', '--detach', name);
    return join(repo.root, name);
  }

  it('hands an answer that another worktree recorded to the worktree that asked, when its agent checks', async () => {
    repo = engineRepo();
    repo.commit('initial');
    const asking = worktree('asking');
    const other = worktree('other');
    await repo.engine(fakeClock(ASKED), asking).ask({ ...guestCheckout, priority: 'blocking' });
    await writeLocalAnswer(await stateDir(repo.root), ID, { option: 1, by: ME, at: ANSWERED, via: 'cli' });

    const found = await repo.engine(fakeClock(NEXT_SESSION), other).find({ topic: TOPIC });

    expect(found).toMatchObject({ decisions: [{ id: ID, state: 'decided' }] });
    expect(existsSync(join(other, 'decisions'))).toBe(false);
    expect(existsSync(join(asking, 'decisions'))).toBe(false);
    const checked = await repo.engine(fakeClock(NEXT_SESSION), asking).check({ ticket: ID });
    expect(checked).toMatchObject({ status: 'decided', decision: { file: `decisions/2027/01/${ID}.md` } });
    expect(readDecision(asking, ID)).toMatchObject({ status: 'decided', decision: 'No, account required' });
  });

  it('leaves an answer that arrives during the in-call wait in the asking worktree only', async () => {
    repo = engineRepo();
    repo.commit('initial');
    const asking = worktree('asking');
    const clock = fakeClock(ASKED, async (elapsed) => {
      if (elapsed !== 2000) return;
      await writeLocalAnswer(await stateDir(repo.root), ID, { option: 1, by: ME, at: ANSWERED, via: 'cli' });
    });

    const asked = await repo.engine(clock, asking).ask({ ...guestCheckout, priority: 'blocking' });

    expect(asked).toMatchObject({ status: 'decided' });
    expect(readDecision(asking, ID)).toMatchObject({ status: 'decided', decision: 'No, account required' });
    expect(existsSync(join(repo.root, 'decisions'))).toBe(false);
  });

  it('writes a decision recorded in a linked worktree into that worktree only', async () => {
    repo = engineRepo();
    repo.commit('initial');
    const asking = worktree('asking');
    const id = '2027-01-12-search-engine';

    const recorded = await repo.engine(fakeClock(ASKED), asking).record({
      question: 'Which search engine do we use?',
      decision: 'Postgres full-text search until we pass a million rows.',
      title: 'search engine',
    });

    expect(recorded).toMatchObject({ status: 'recorded', decision: { id } });
    expect(readDecision(asking, id)).toMatchObject({ status: 'decided', via: 'chat' });
    expect(existsSync(join(repo.root, 'decisions'))).toBe(false);
  });

  it("brings the asking worktree's assumption up to date when a person answers from the main checkout", async () => {
    repo = engineRepo();
    repo.commit('initial');
    const asking = worktree('asking');
    await repo.engine(fakeClock(ASKED), asking).ask(guestCheckout);
    expect(readDecision(asking, ID)).toMatchObject({ status: 'assumed' });

    await repo.engine(fakeClock(ANSWERED)).answer(ID, { option: 1, by: ME });

    expect(existsSync(join(repo.root, 'decisions'))).toBe(false);
    await repo.engine(fakeClock(NEXT_SESSION), asking).find({ topic: TOPIC });
    expect(readDecision(asking, ID)).toMatchObject({ status: 'decided', overturned: true, followUp: 'open' });
  });
});
