import { afterEach, describe, expect, it } from 'vitest';
import { FakeSlack } from '../transports/fake-slack.js';
import { ALEX, agentAnswer, agentInbox, ASKED, ID, openTickets, peopleAndAgents, retries, SLACK } from './agents.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ANSWERED = '2027-03-02T10:14:03Z';
const LATER = '2027-03-02T10:20:00Z';
const ALONE = '{ name: CTO agent, owner: alex, roles: [tech-lead], confirm: false }';

describe('Engine with an agent decider that may decide alone', () => {
  let repo: ReturnType<typeof engineRepo>;
  let slack: FakeSlack;

  afterEach(() => {
    repo.remove();
  });

  function setUp(more = '') {
    repo = engineRepo(peopleAndAgents(ALONE, more));
    slack = new FakeSlack();
  }

  const engine = (at: string) => repo.engine(fakeClock(at), repo.root, slack);

  async function answered(answer = agentAnswer(ANSWERED)) {
    await engine(ASKED).ask(retries);
    await (await agentInbox(repo.root)).answer(ID, answer);
    return engine(LATER).sync();
  }

  it('records the answer as decided when confirm is off, with the owner accountable', async () => {
    setUp();

    await answered();

    const decision = readDecision(repo.root, ID);
    expect(decision).toMatchObject({
      status: 'decided',
      decision: 'Three times',
      chosen: 0,
      decidedBy: 'cto',
      via: 'agent-decider',
      accountable: 'alex',
      assumedBy: 'cto',
      confidence: 0.85,
      decidedAt: ANSWERED,
    });
    expect(decision?.awaiting).toBeUndefined();
    expect(decision?.assumed).toBeUndefined();
    expect(await openTickets(repo.root)).toEqual([]);
  });

  it.each([
    [' three TIMES ', { decision: 'Three times', chosen: 0 }],
    ['Three', { decision: 'Three', customAnswer: true }],
  ])('records the text %j as an option only when it equals one', async (words, expected) => {
    setUp();

    await answered(agentAnswer(ANSWERED, { option: undefined, text: words }));

    const { decision, chosen, customAnswer } = readDecision(repo.root, ID)!;
    expect({ decision, chosen, customAnswer }).toEqual(expected);
  });

  it('tells the owner in Slack as for an fyi note, and asks nothing', async () => {
    setUp(SLACK);

    await answered();

    const [message, ...more] = slack.messages();
    expect(more).toEqual([]);
    expect(message?.text.match(/<[@!#][^>]*>/g)).toEqual([`<@${ALEX}>`]);
    expect(message?.text).toContain('cto answered with confidence 0.85: ADR 7 caps retries at three');
    expect(message?.text).toContain(`run notmycall answer ${ID}`);
    expect(slack.calls.map(({ method }) => method)).not.toContain('reactions.add');
  });
});
