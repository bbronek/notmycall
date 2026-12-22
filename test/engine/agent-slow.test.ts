import { afterEach, describe, expect, it } from 'vitest';
import { FakeSlack } from '../transports/fake-slack.js';
import { agentInbox, ASKED, ID, openTickets, peopleAndAgents, retries} from './agents.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const WITHOUT = 'tech-lead decides architecture, and cto answers first for alex. alex answers this without cto.';

function minutesAfterAsking(minutes: number): string {
  return new Date(Date.parse(ASKED) + minutes * 60_000).toISOString();
}

describe('Engine with an agent decider that does not answer in time', () => {
  let repo: ReturnType<typeof engineRepo>;
  let slack: FakeSlack;

  afterEach(() => {
    repo.remove();
  });

  function setUp(cto?: string, more = '') {
    repo = engineRepo(peopleAndAgents(cto, more));
    slack = new FakeSlack();
  }

  const engine = (at: string) => repo.engine(fakeClock(at), repo.root, slack);

  it('keeps the question with the agent decider for ten minutes, then hands it to the owner', async () => {
    setUp();
    await engine(ASKED).ask(retries);

    await engine(minutesAfterAsking(9.9)).sync();
    const [waiting] = await openTickets(repo.root);
    await engine(minutesAfterAsking(10)).sync();

    expect(waiting).toMatchObject({ decider: 'cto', transport: 'agent' });
    const [ticket] = await openTickets(repo.root);
    expect(ticket).toMatchObject({ decider: 'alex', transport: 'local', because: WITHOUT });
    expect(ticket?.agentAnswer).toBeUndefined();
    expect(await (await agentInbox(repo.root)).questions('cto')).toEqual([]);
  });

  it('refuses a late answer from the agent decider and records the decision of the owner', async () => {
    setUp();
    await engine(ASKED).ask(retries);
    await engine(minutesAfterAsking(10)).sync();

    const late = (await agentInbox(repo.root)).answer(ID, {
      by: 'cto',
      option: 1,
      confidence: 0.9,
      reason: 'Five matches the provider.',
      at: minutesAfterAsking(11),
    });
    await expect(late).rejects.toThrow(`cto cannot answer ${ID}: it is alex's call.`);
    await engine(minutesAfterAsking(12)).answer(ID, { option: 0, by: 'alex' });

    const decision = readDecision(repo.root, ID);
    expect(decision).toMatchObject({ status: 'decided', decidedBy: 'alex', decision: 'Three times' });
  });
});
