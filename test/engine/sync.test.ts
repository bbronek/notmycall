import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stateDir, TicketStore } from '../../src/state.js';
import { writeLocalAnswer } from '../../src/transports/local.js';
import { type Answer, type AskRequest, NotMyCallError, type Ticket } from '../../src/types.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ASKED = '2027-01-12T10:09:41Z';
const ANSWERED = '2027-01-12T10:24:10Z';
const NEXT_SESSION = '2027-01-12T14:02:00Z';
const ID = '2027-01-12-guest-checkout';
const ME = 'priya-patel';
const example = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'example.yml'), 'utf8');

const guestCheckout: AskRequest = {
  question: 'Should guests be able to check out without an account?',
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  kind: 'scope',
  paths: ['app/checkout/cart.rb'],
  askedBy: 'claude-code',
};

describe('Engine sync', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    vi.restoreAllMocks();
    repo.remove();
  });

  async function tickets() {
    return new TicketStore(await stateDir(repo.root)).list();
  }

  async function answerFiles(): Promise<string[]> {
    const dir = join(await stateDir(repo.root), 'answers');
    return existsSync(dir) ? readdirSync(dir) : [];
  }

  async function answerInInbox(reply: Omit<Answer, 'at' | 'via'>, at = ANSWERED): Promise<void> {
    await writeLocalAnswer(await stateDir(repo.root), ID, { ...reply, at, via: 'cli' });
  }

  it("records an answer given between sessions at the next session's first call, and lists its follow-up", async () => {
    repo = engineRepo();
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);
    await answerInInbox({ option: 1, by: ME });

    const result = await repo.engine(fakeClock(NEXT_SESSION)).find({ topic: 'guest checkout without account' });

    const written = readDecision(repo.root, ID);
    expect(written).toMatchObject({
      status: 'decided',
      decision: 'No, account required',
      overturned: true,
      followUp: 'open',
      decidedBy: ME,
      via: 'inbox',
      decidedAt: ANSWERED,
    });
    expect(result).toMatchObject({ status: 'found', decisions: [{ id: ID, state: 'decided' }] });
    expect(result.openFollowUps).toEqual([written]);
    expect(await tickets()).toEqual([]);
    expect(await answerFiles()).toEqual([]);
  });

  it('records the answers and serves every call when one ticket file cannot be read', async () => {
    repo = engineRepo();
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);
    writeFileSync(join(await stateDir(repo.root), 'tickets', 'notes.json'), '{ not json');
    await answerInInbox({ option: 1, by: ME });

    const result = await repo.engine(fakeClock(NEXT_SESSION)).find({ topic: 'guest checkout without account' });

    expect(result).toMatchObject({ status: 'found', decisions: [{ id: ID, state: 'decided' }] });
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'decided', decision: 'No, account required' });
  });

  it('syncs before a call only once the throttle has passed since the last sync', async () => {
    repo = engineRepo();
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);
    await answerInInbox({ option: 1, by: ME });

    await repo.engine(fakeClock('2027-01-12T10:09:55Z')).check();
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'assumed' });

    await repo.engine(fakeClock('2027-01-12T10:09:56Z')).check();
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'decided' });
  });

  it('routes open questions again by the current NOTMYCALL.yml, and takes answers from the new decider', async () => {
    repo = engineRepo(example);
    await repo.engine(fakeClock(ASKED)).ask({ ...guestCheckout, recommendation: undefined });
    repo.write('NOTMYCALL.yml', example.replace('owner: priya', 'owner: sam'));

    await repo.engine(fakeClock(ANSWERED)).sync();

    expect(await tickets()).toEqual([
      expect.objectContaining({
        decider: 'sam',
        because: 'product decides scope, and sam owns checkout',
      }),
    ]);
    const engine = repo.engine(fakeClock(ANSWERED));
    await expect(engine.answer(ID, { option: 1, by: 'priya' })).rejects.toThrow(
      new NotMyCallError(`priya cannot answer ${ID}: it is sam's call.`),
    );
    await engine.answer(ID, { option: 1, by: 'sam' });
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'decided', decidedBy: 'sam' });
  });

  it('makes an assumption await the new decider once its question is routed again', async () => {
    repo = engineRepo(example);
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'assumed', awaiting: 'priya' });
    repo.write('NOTMYCALL.yml', example.replace('owner: priya', 'owner: sam'));

    await repo.engine(fakeClock(ANSWERED)).sync();

    expect(await tickets()).toMatchObject([{ decider: 'sam' }]);
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'assumed', awaiting: 'sam', decidedAt: ASKED });
  });

  it('does not bring back a ticket that was answered while sync routed it again', async () => {
    repo = engineRepo(example);
    await repo.engine(fakeClock(ASKED)).ask({ ...guestCheckout, recommendation: undefined });
    repo.write('NOTMYCALL.yml', example.replace('owner: priya', 'owner: sam'));
    const save = TicketStore.prototype.save;
    vi.spyOn(TicketStore.prototype, 'save').mockImplementationOnce(async function (this: TicketStore, ticket: Ticket) {
      await repo.engine(fakeClock(ANSWERED)).answer(ID, { option: 1, by: 'priya' });
      await save.call(this, ticket);
    });

    await repo.engine(fakeClock(ANSWERED)).sync();

    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'decided', decidedBy: 'priya' });
    expect(await tickets()).toEqual([]);
  });
});
