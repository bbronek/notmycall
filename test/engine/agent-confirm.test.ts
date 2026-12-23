import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stateDir } from '../../src/state.js';
import { FakeSlack } from '../transports/fake-slack.js';
import { ALEX, agentAnswer, agentInbox, ASKED, ID, peopleAndAgents, retries, SLACK } from './agents.js';
import { decisionFile, engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ANSWERED = '2027-03-02T10:14:03Z';
const LATER = '2027-03-02T10:20:00Z';
const REASON = 'ADR 7 caps retries at three, and the provider deduplicates for 24 hours.';

describe('Engine with an agent decider that answers', () => {
  let repo: ReturnType<typeof engineRepo>;
  let slack: FakeSlack;

  afterEach(() => {
    repo.remove();
  });

  function setUp(more = '') {
    repo = engineRepo(peopleAndAgents(undefined, more));
    slack = new FakeSlack();
  }

  const engine = (at: string) => repo.engine(fakeClock(at), repo.root, slack);

  async function answered(answer = agentAnswer(ANSWERED)) {
    await engine(ASKED).ask(retries);
    await (await agentInbox(repo.root)).answer(ID, answer);
    return engine(LATER).sync();
  }

  it('records a confident answer as an assumption that awaits the owner', async () => {
    setUp();

    const { recorded } = await answered();

    expect(recorded.map(({ id }) => id)).toEqual([ID]);
    expect(readDecision(repo.root, ID)).toMatchObject({
      status: 'assumed',
      decision: 'Three times',
      assumed: 0,
      decidedBy: 'cto',
      via: 'agent-decider',
      accountable: 'alex',
      awaiting: 'alex',
      assumedBy: 'cto',
      reason: REASON,
      confidence: 0.85,
      model: 'example-model-1',
      decidedAt: ANSWERED,
      askedBy: 'dev-1',
      askedAt: ASKED,
    });
  });

  it('keeps the review date someone added to the assumption of the asker', async () => {
    setUp();
    await engine(ASKED).ask(retries);
    const file = join(repo.root, decisionFile(ID));
    writeFileSync(file, readFileSync(file, 'utf8').replace('\nvia:', '\nreview_after: 2027-06-01\nvia:'));
    await (await agentInbox(repo.root)).answer(ID, agentAnswer(ANSWERED));

    await engine(LATER).sync();

    expect(readDecision(repo.root, ID)).toMatchObject({ decidedBy: 'cto', reviewAfter: '2027-06-01' });
  });

  it('opens a follow-up for the asker when the agent decider chose another option than it recommended', async () => {
    setUp();
    await answered();

    const listed = await engine(LATER).find({ topic: 'webhook retries' });

    expect(readDecision(repo.root, ID)).toMatchObject({ overturned: true, followUp: 'open' });
    expect(listed.openFollowUps.map(({ id }) => id)).toEqual([ID]);
  });

  it.each([
    ['answers', (at: string) => engine(at).answer(ID, { option: 0, by: 'alex' })],
    ['withdraws', (at: string) => engine(at).cancel(ID)],
  ])('removes an agent answer that arrived after the hand-over when the owner %s the question', async (_, close) => {
    setUp();
    await answered();
    const late = join(await stateDir(repo.root), 'agent-answers', `${ID}.json`);
    writeFileSync(late, JSON.stringify(agentAnswer(LATER)));

    await close(LATER);

    expect(existsSync(late)).toBe(false);
  });

  it('asks the owner in Slack, with the answer marked, its reason, and no other mention', async () => {
    setUp(SLACK);

    await answered(agentAnswer(ANSWERED, { reason: 'Three is enough. <!channel> agree?' }));

    const [message, ...more] = slack.messages();
    expect(more).toEqual([]);
    expect(message?.text).toContain('Three times   (the agent is proceeding on this)');
    expect(message?.text).toContain('cto answered with confidence 0.85: Three is enough. &lt;!channel&gt; agree?');
    expect(message?.text.match(/<[@!#][^>]*>/g)).toEqual([`<@${ALEX}>`]);
  });

  it("returns the agent decider's answer to a blocking question inside the call", async () => {
    setUp();
    const clock = fakeClock(ASKED, async (elapsed) => {
      if (elapsed === 4_000) await (await agentInbox(repo.root)).answer(ID, agentAnswer(ANSWERED));
    });

    const result = await repo.engine(clock).ask({ ...retries, priority: 'blocking' });

    expect(result).toMatchObject({
      status: 'assumed',
      decision: { id: ID, status: 'assumed', decision: 'Three times', assumedBy: 'cto', awaiting: 'alex' },
      next: 'Proceed on this answer from cto. alex confirms it before merge.',
    });
    expect(clock.slept).toEqual([2_000, 2_000]);
  });
});
