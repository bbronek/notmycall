import { afterEach, describe, expect, it } from 'vitest';
import { FakeSlack } from '../transports/fake-slack.js';
import { agentAnswer, agentInbox, ASKED, ID, openTickets, peopleAndAgents, retries} from './agents.js';
import { engineRepo, fakeClock, isolateFromGit} from './repo.js';

isolateFromGit();

const ANSWERED = '2027-03-02T10:14:03Z';
const LATER = '2027-03-02T10:20:00Z';
const CONFIRMED = '2027-03-02T11:02:00Z';
const ALONE = '{ name: CTO agent, owner: alex, roles: [tech-lead], confirm: false }';

const agentFacts = {
  assumedBy: 'cto',
  accountable: 'alex',
  reason: 'ADR 7 caps retries at three, and the provider deduplicates for 24 hours.',
  confidence: 0.85,
  model: 'example-model-1',
};

describe("Engine with the owner of an agent decider confirming or overturning the agent's answer", () => {
  let repo: ReturnType<typeof engineRepo>;
  let slack: FakeSlack;

  afterEach(() => {
    repo.remove();
  });

  async function answered(cto?: string, more = '', recommendation = 0) {
    repo = engineRepo(peopleAndAgents(cto, more));
    slack = new FakeSlack();
    await engine(ASKED).ask({ ...retries, recommendation });
    await (await agentInbox(repo.root)).answer(ID, agentAnswer(ANSWERED));
    await engine(LATER).sync();
  }

  const engine = (at: string) => repo.engine(fakeClock(at), repo.root, slack);

  it("keeps the agent decider's answer and its reason when the owner confirms it", async () => {
    await answered();

    const decision = await engine(CONFIRMED).answer(ID, { option: 0, by: 'alex' });

    expect(decision).toMatchObject({
      status: 'decided',
      decision: 'Three times',
      chosen: 0,
      assumed: 0,
      overturned: false,
      decidedBy: 'alex',
      via: 'inbox',
      decidedAt: CONFIRMED,
      ...agentFacts,
    });
    expect(decision.followUp).toBeUndefined();
    expect(decision.awaiting).toBeUndefined();
    expect(await openTickets(repo.root)).toEqual([]);
  });

  it("overturns the agent decider's answer with another option and opens a follow-up", async () => {
    await answered();

    const decision = await engine(CONFIRMED).answer(ID, { option: 1, by: 'alex' });

    expect(decision).toMatchObject({
      status: 'decided',
      decision: 'Five times',
      chosen: 1,
      assumed: 0,
      overturned: true,
      followUp: 'open',
      decidedBy: 'alex',
      ...agentFacts,
    });
  });

  it("keeps the asker's follow-up open when the owner confirms an answer unlike its recommendation", async () => {
    await answered(undefined, '', 1);

    const decision = await engine(CONFIRMED).answer(ID, { option: 0, by: 'alex' });

    expect(decision).toMatchObject({ overturned: false, followUp: 'open' });
  });

  it('refuses the confirmation of anyone but the owner', async () => {
    await answered();

    await expect(engine(CONFIRMED).answer(ID, { option: 0, by: 'priya' })).rejects.toThrow(
      `priya cannot answer ${ID}: it is alex's call.`,
    );
  });

  it('lets the owner overturn a decision the agent decider made alone', async () => {
    await answered(ALONE);

    const decision = await engine(CONFIRMED).answer(ID, { option: 1, by: 'alex' });

    expect(decision).toMatchObject({
      status: 'decided',
      decision: 'Five times',
      chosen: 1,
      assumed: 0,
      overturned: true,
      followUp: 'open',
      decidedBy: 'alex',
      ...agentFacts,
    });
  });
});
