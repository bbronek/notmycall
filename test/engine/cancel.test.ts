import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stateDir, TicketStore } from '../../src/state.js';
import { writeLocalAnswer } from '../../src/transports/local.js';
import { type AskRequest, NotMyCallError } from '../../src/types.js';
import { FakeSlack } from '../transports/fake-slack.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ASKED = '2027-01-12T10:09:41Z';
const CANCELED = '2027-01-12T11:00:00Z';
const LATER = '2027-01-12T12:00:00Z';
const ID = '2027-01-12-guest-checkout';
const fixture = (name: string) => readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', name), 'utf8');

const guestCheckout: AskRequest = {
  question: 'Should guests be able to check out without an account?',
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  kind: 'scope',
  paths: ['app/checkout/cart.rb'],
};

describe('Engine.cancel', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  async function tickets() {
    return new TicketStore(await stateDir(repo.root)).list();
  }

  async function answerFiles(): Promise<string[]> {
    const dir = join(await stateDir(repo.root), 'answers');
    return existsSync(dir) ? readdirSync(dir) : [];
  }

  it('withdraws an open question, so a later answer finds no question', async () => {
    repo = engineRepo(fixture('example.yml'));
    await repo.engine(fakeClock(ASKED)).ask({ ...guestCheckout, recommendation: undefined, priority: 'blocking' });
    await writeLocalAnswer(await stateDir(repo.root), ID, { option: 1, by: 'priya', at: ASKED, via: 'cli' });

    const withdrawn = await repo.engine(fakeClock(CANCELED)).cancel(ID);

    expect(withdrawn).toMatchObject({ id: ID, decider: 'priya' });
    expect(await tickets()).toEqual([]);
    expect(await answerFiles()).toEqual([]);
    await expect(repo.engine(fakeClock(LATER)).answer(ID, { option: 1, by: 'priya' })).rejects.toThrow(
      new NotMyCallError(`There is no open question ${ID}. Run notmycall inbox to list them.`),
    );
    await repo.engine(fakeClock(LATER)).sync();
    expect(existsSync(join(repo.root, 'decisions', '2027', '01', `${ID}.md`))).toBe(false);
  });

  it('leaves the assumption of a withdrawn question in place, awaiting nobody', async () => {
    repo = engineRepo(fixture('example.yml'));
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);

    await repo.engine(fakeClock(CANCELED)).cancel(ID);

    const decision = readDecision(repo.root, ID);
    expect(decision).toMatchObject({ status: 'assumed', decision: 'Yes, email only' });
    expect(decision).not.toHaveProperty('awaiting');
    expect(await tickets()).toEqual([]);
  });

  it('keeps a withdrawn question withdrawn when a sync was polling at the time', async () => {
    repo = engineRepo(fixture('slack.yml'));
    const slack = new FakeSlack();
    await repo.engine(fakeClock(ASKED), repo.root, slack).ask({ ...guestCheckout, priority: 'blocking' });
    slack.react('U012ABCDEF', 'two');
    const get = slack.reactions.get;
    let canceled = false;
    slack.reactions.get = async (args) => {
      if (!canceled) {
        canceled = true;
        await repo.engine(fakeClock(CANCELED), repo.root, slack).cancel(ID);
      }
      return get(args);
    };

    await repo.engine(fakeClock(CANCELED), repo.root, slack).sync();

    expect(await tickets()).toEqual([]);
  });
});
