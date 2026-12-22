import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stateDir, TicketStore } from '../../src/state.js';
import { writeLocalAnswer } from '../../src/transports/local.js';
import { type AskRequest} from '../../src/types.js';
import { CHANNEL, FakeSlack, requestError } from '../transports/fake-slack.js';
import { decisionFile, engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ASKED = '2027-01-12T10:09:41Z';
const ANSWERED = '2027-01-12T10:24:10Z';
const SEEN = '2027-01-12T10:30:00Z';
const ID = '2027-01-12-guest-checkout';
const SEARCH = '2027-01-12-search-ranking';
const PRIYA = 'U012ABCDEF';
const config = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'slack.yml'), 'utf8');

const guestCheckout: AskRequest = {
  question: 'Should guests be able to check out without an account?',
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  kind: 'scope',
  paths: ['app/checkout/cart.rb'],
  askedBy: 'claude-code',
};

const searchRanking: AskRequest = {
  question: 'Should search rank products in stock above cheaper ones?',
  title: 'search ranking',
  options: ['Stock first', 'Price first'],
  recommendation: 0,
  kind: 'ux',
  paths: ['app/search/rank.rb'],
  askedBy: 'claude-code',
};

function secondsAfter(start: string, seconds: number): string {
  return new Date(Date.parse(start) + seconds * 1000).toISOString().replace('.000Z', 'Z');
}

describe('Engine with Slack', () => {
  let repo: ReturnType<typeof engineRepo>;
  let slack: FakeSlack;

  beforeEach(() => {
    repo = engineRepo(config);
    slack = new FakeSlack();
  });

  afterEach(() => {
    repo.remove();
  });

  function engine(at: string) {
    return repo.engine(fakeClock(at), repo.root, slack);
  }

  async function tickets() {
    return new TicketStore(await stateDir(repo.root)).list();
  }

  async function answerFiles(): Promise<string[]> {
    const dir = join(await stateDir(repo.root), 'answers');
    return existsSync(dir) ? readdirSync(dir) : [];
  }

  it('records an answer given on the command line at once and confirms it in the thread', async () => {
    await engine(ASKED).ask(guestCheckout);

    const decision = await engine(ANSWERED).answer(ID, { option: 1, by: 'priya' });

    expect(decision).toMatchObject({ status: 'decided', chosen: 1, decidedBy: 'priya', via: 'inbox' });
    expect(slack.thread().map(({ text }) => text)).toEqual([`Recorded in ${decisionFile(ID)}, decided by priya.`]);
    expect(await tickets()).toEqual([]);
    expect(await answerFiles()).toEqual([]);
  });

  async function syncAt(...seconds: number[]): Promise<void> {
    for (const second of seconds) await engine(secondsAfter(SEEN, second)).sync();
  }

  function decided(id = ID): boolean {
    return existsSync(join(repo.root, decisionFile(id))) && readDecision(repo.root, id)?.status === 'decided';
  }

  it("records the decider's number reaction once it has stood for the grace period", async () => {
    await engine(ASKED).ask(guestCheckout);
    slack.react(PRIYA, 'two');

    await syncAt(0, 19);
    expect(decided()).toBe(false);
    await syncAt(20);

    expect(readDecision(repo.root, ID)).toMatchObject({
      status: 'decided',
      chosen: 1,
      decidedBy: 'priya',
      via: 'slack-reaction',
      evidence: `https://acme.slack.com/archives/${CHANNEL}/p${slack.messages()[0]?.ts.replace('.', '')}`,
      decidedAt: SEEN,
    });
    expect(await tickets()).toEqual([]);
  });

  it('records nothing when the reaction is removed within the grace period', async () => {
    await engine(ASKED).ask(guestCheckout);
    slack.react(PRIYA, 'two');
    await syncAt(0);

    slack.unreact(PRIYA, 'two');
    await syncAt(10, 30, 60);

    expect(decided()).toBe(false);
    expect(await tickets()).toEqual([expect.not.objectContaining({ seenAnswer: expect.anything() })]);
  });

  it('keeps the grace period running through a failed poll', async () => {
    await engine(ASKED).ask(guestCheckout);
    slack.react(PRIYA, 'two');
    await syncAt(0);
    slack.fail('reactions.get', requestError());
    await syncAt(10);
    slack.restore('reactions.get');

    await syncAt(20);

    expect(readDecision(repo.root, ID)).toMatchObject({ chosen: 1, decidedAt: SEEN });
  });

  it('keeps a deferral made while a sync polled Slack', async () => {
    await engine(ASKED).ask({ ...guestCheckout, priority: 'blocking' });
    slack.react(PRIYA, 'two');
    const get = slack.reactions.get;
    let deferred = false;
    slack.reactions.get = async (args) => {
      if (!deferred) {
        deferred = true;
        await engine(SEEN).defer(ID, { by: 'priya', reason: 'Legal has to confirm what we may store.' });
      }
      return get(args);
    };

    await syncAt(0);

    expect(await tickets()).toEqual([
      expect.objectContaining({ deferred: expect.objectContaining({ by: 'priya' }), seenAnswer: expect.anything() }),
    ]);
  });

  it('syncs each question through the transport that delivered it, after notify.via changes', async () => {
    await engine(ASKED).ask(guestCheckout);
    repo.write('NOTMYCALL.yml', config.replace('via: slack', 'via: local'));
    await engine(ASKED).ask(searchRanking);
    slack.react(PRIYA, 'two');
    const answer = { option: 1, by: 'sam', at: ANSWERED, via: 'cli' } as const;
    await writeLocalAnswer(await stateDir(repo.root), SEARCH, answer);

    await syncAt(0, 20);

    expect(slack.messages()).toHaveLength(1);
    expect(readDecision(repo.root, ID)).toMatchObject({ chosen: 1, via: 'slack-reaction', decidedBy: 'priya' });
    expect(readDecision(repo.root, SEARCH)).toMatchObject({ chosen: 1, via: 'inbox', decidedBy: 'sam' });
    expect(await tickets()).toEqual([]);
  });
});
