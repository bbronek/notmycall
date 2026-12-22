import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stateDir, TicketStore } from '../../src/state.js';
import { text } from '../../src/texts.js';
import { writeLocalAnswer } from '../../src/transports/local.js';
import { type AskRequest, NotMyCallError, type Ticket } from '../../src/types.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ASKED = '2027-01-12T10:09:41Z';
const DEFERRED = '2027-01-12T11:00:00Z';
const LATER = '2027-01-15T09:00:00Z';
const ID = '2027-01-12-guest-checkout';
const REASON = 'Legal has to confirm what we may store about guests.';
const example = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'example.yml'), 'utf8');

const guestCheckout: AskRequest = {
  question: 'Should guests be able to check out without an account?',
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  kind: 'scope',
  paths: ['app/checkout/cart.rb'],
  priority: 'blocking',
};

describe('Engine.defer', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    vi.restoreAllMocks();
    repo.remove();
  });

  async function answerFiles(): Promise<string[]> {
    const dir = join(await stateDir(repo.root), 'answers');
    return existsSync(dir) ? readdirSync(dir) : [];
  }

  it('stops the fallback clock, and check then returns the question as pending with the reason', async () => {
    repo = engineRepo(example);
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);

    const deferred = await repo.engine(fakeClock(DEFERRED)).defer(ID, { by: 'priya', reason: REASON });

    expect(deferred).toMatchObject({ id: ID, deferred: { by: 'priya', reason: REASON, at: DEFERRED } });
    expect(await repo.engine(fakeClock(LATER)).check({ ticket: ID })).toMatchObject({
      status: 'pending',
      ticket: { id: ID, deferred: { by: 'priya', reason: REASON, at: DEFERRED } },
      next: text('next.pending_deferred'),
    });
    expect(existsSync(join(repo.root, 'decisions', '2027', '01', `${ID}.md`))).toBe(false);
    await repo.engine(fakeClock(LATER)).answer(ID, { option: 1, by: 'priya' });
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'decided', decidedBy: 'priya' });
  });

  it('stops the fallback clock for a call that was already waiting when the question was deferred', async () => {
    repo = engineRepo(example);
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);
    const waiting = fakeClock('2027-01-13T10:09:21Z', async (elapsed) => {
      if (elapsed !== 4000) return;
      await repo.engine(fakeClock('2027-01-13T10:09:25Z')).defer(ID, { by: 'priya', reason: REASON });
    });

    const result = await repo.engine(waiting).check({ ticket: ID, waitSeconds: 50 });

    expect(result).toMatchObject({
      status: 'pending',
      ticket: { id: ID, deferred: { by: 'priya', reason: REASON } },
      next: text('next.pending_deferred'),
    });
    expect(existsSync(join(repo.root, 'decisions', '2027', '01', `${ID}.md`))).toBe(false);
  });

  it('lets only the decider defer an open question, and only with a reason', async () => {
    repo = engineRepo(example);
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);
    const engine = repo.engine(fakeClock(DEFERRED));

    await expect(engine.defer(ID, { by: 'sam', reason: REASON })).rejects.toThrow(
      new NotMyCallError(`sam cannot defer ${ID}: it is priya's call.`),
    );
    await expect(engine.defer(ID, { by: 'priya', reason: ' ' })).rejects.toThrow(
      new NotMyCallError(`Say why ${ID} cannot be decided yet.`),
    );
    await expect(engine.defer('2027-01-12-unknown', { by: 'priya', reason: REASON })).rejects.toThrow(
      new NotMyCallError('There is no open question 2027-01-12-unknown. Run notmycall inbox to list them.'),
    );
    await expect(engine.defer('../x', { by: 'priya', reason: REASON })).rejects.toThrow(
      new NotMyCallError('The decision id ../x is not valid. An id holds lower-case letters, digits and hyphens.'),
    );
    expect(await new TicketStore(await stateDir(repo.root)).list()).toEqual([
      expect.not.objectContaining({ deferred: expect.anything() }),
    ]);
  });

  it('records an answer already waiting in the inbox instead of deferring, and leaves no answer behind', async () => {
    repo = engineRepo(example);
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);
    await writeLocalAnswer(await stateDir(repo.root), ID, { option: 1, by: 'priya', at: ASKED, via: 'cli' });

    await expect(repo.engine(fakeClock(DEFERRED)).defer(ID, { by: 'priya', reason: REASON })).rejects.toThrow(
      new NotMyCallError(`There is no open question ${ID}. Run notmycall inbox to list them.`),
    );
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'decided', decision: 'No, account required' });
    expect(await answerFiles()).toEqual([]);
  });

  it('does not bring back a question that was answered while it was being deferred', async () => {
    repo = engineRepo(example);
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);
    const save = TicketStore.prototype.save;
    vi.spyOn(TicketStore.prototype, 'save').mockImplementationOnce(async function (this: TicketStore, ticket: Ticket) {
      await repo.engine(fakeClock(DEFERRED)).answer(ID, { option: 1, by: 'priya' });
      await save.call(this, ticket);
    });

    await expect(repo.engine(fakeClock(DEFERRED)).defer(ID, { by: 'priya', reason: REASON })).rejects.toThrow(
      new NotMyCallError(`There is no open question ${ID}. Run notmycall inbox to list them.`),
    );
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'decided', decidedBy: 'priya' });
    expect(await new TicketStore(await stateDir(repo.root)).list()).toEqual([]);
  });
});
