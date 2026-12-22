import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { askResult } from '../../src/results.js';
import { readEvents, stateDir, TicketStore } from '../../src/state.js';
import { text } from '../../src/texts.js';
import { type AskRequest, NotMyCallError } from '../../src/types.js';
import { CHANNEL, FakeSlack } from '../transports/fake-slack.js';
import { decisionFile, engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const START = '2027-01-12T10:00:00Z';
const PRIYA = 'U012ABCDEF';
const LATER = '2027-01-12T11:00:00Z';
const ID = '2027-01-12-archived-products-search';
const team = 'people:\n  priya: {}\n  alex: {}\ndefault: priya\n';
const notes = `${team}priorities:\n  fyi: { file: false }\n`;
const slackNotes =
  'people:\n' +
  `  priya: { slack: ${PRIYA} }\n` +
  'default: priya\n' +
  `notify: { via: slack, slack: { channel: ${CHANNEL} } }\n` +
  'priorities:\n  fyi: { file: false }\n';

const archivedProducts: AskRequest = {
  question: 'Should search index archived products too?',
  title: 'archived products search',
  options: ['Yes, index them', 'No, skip them'],
  recommendation: 1,
  kind: 'scope',
  paths: ['app/search/index.rb'],
  priority: 'fyi',
  askedBy: 'review-bot',
};

describe('Engine with fyi notes', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  function engine(at = START, slack?: FakeSlack) {
    return repo.engine(fakeClock(at), repo.root, slack);
  }

  async function tickets() {
    return new TicketStore(await stateDir(repo.root)).list();
  }

  async function events() {
    return (await readEvents(await stateDir(repo.root))).map(({ event }) => event);
  }

  const hasFile = () => existsSync(join(repo.root, decisionFile(ID)));

  it('keeps an fyi note in the inbox without a file until someone answers it', async () => {
    repo = engineRepo(notes);

    const asked = await engine().ask(archivedProducts);

    expect(asked).toMatchObject({
      status: 'assumed',
      decision: { id: ID, status: 'assumed', decision: 'No, skip them', assumed: 1, decidedBy: 'agent' },
      route: { decider: { key: 'priya' } },
      next: text('next.assumed'),
    });
    expect(askResult(asked).file).toBeUndefined();
    expect(hasFile()).toBe(false);
    expect(await events()).toEqual(['ask', 'delivered']);
    expect(await engine(LATER).check()).toMatchObject({
      status: 'open',
      tickets: [{ id: ID, priority: 'fyi', decider: 'priya', recommendation: 1 }],
    });

    const again = await engine(LATER).ask({ ...archivedProducts, question: 'Do archived products belong in search?' });
    expect(again).toMatchObject({ status: 'review_existing', related: [{ id: ID, state: 'open' }] });

    const decision = await engine(LATER).answer(ID, { option: 0, by: 'priya' });

    expect(decision).toMatchObject({
      status: 'decided',
      decision: 'Yes, index them',
      chosen: 0,
      assumed: 1,
      overturned: true,
      followUp: 'open',
      decidedBy: 'priya',
      via: 'inbox',
      askedBy: 'review-bot',
      file: decisionFile(ID),
    });
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'decided', overturned: true, assumed: 1 });
    expect(await tickets()).toEqual([]);
  });

  it('takes the answer to an fyi note from its decider only, as for any open question', async () => {
    repo = engineRepo(notes);
    await engine().ask(archivedProducts);

    await expect(engine(LATER).answer(ID, { option: 0, by: 'alex' })).rejects.toThrow(NotMyCallError);
    expect(hasFile()).toBe(false);
  });

  it('posts an fyi note to Slack, and records the reaction of its decider', async () => {
    repo = engineRepo(slackNotes);
    const slack = new FakeSlack();

    await engine(START, slack).ask(archivedProducts);
    await engine('2027-01-13T09:00:00Z', slack).sync();

    expect(slack.messages()).toHaveLength(1);
    expect(slack.messages()[0]?.text).toContain(text('slack.footer', { id: ID }));
    expect(slack.messages()[0]?.reactions).toEqual(new Map([['one', [slack.bot]], ['two', [slack.bot]]]));
    expect(await tickets()).toMatchObject([{ id: ID, ref: { channel: CHANNEL } }]);
    expect(hasFile()).toBe(false);

    slack.react(PRIYA, 'one');
    await engine('2027-01-13T10:00:00Z', slack).sync();
    const { recorded } = await engine('2027-01-13T10:01:00Z', slack).sync();

    expect(recorded).toMatchObject([
      { id: ID, status: 'decided', chosen: 0, assumed: 1, overturned: true, followUp: 'open', via: 'slack-reaction' },
    ]);
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'decided', decidedBy: 'priya', overturned: true });
    expect(await tickets()).toEqual([]);
    expect(slack.thread().map((reply) => reply.text)).toEqual([`Recorded in ${decisionFile(ID)}, decided by priya.`]);
  });
});
