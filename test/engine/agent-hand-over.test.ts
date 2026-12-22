import { afterEach, describe, expect, it } from 'vitest';
import type { AgentAnswer } from '../../src/types.js';
import { FakeSlack } from '../transports/fake-slack.js';
import { agentAnswer, agentInbox, ASKED, ID, openTickets, peopleAndAgents, retries, SLACK } from './agents.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ANSWERED = '2027-03-02T10:14:03Z';
const LATER = '2027-03-02T10:20:00Z';
const ROUTE = 'tech-lead decides architecture, and cto answers first for alex';
const UNSURE = 'ADR 7 is about payments, not webhooks.';
const HANDED = 'cto handed this to alex';

const handedOver: [string, Partial<AgentAnswer>, string][] = [
  ['an answer below confidence_min', { confidence: 0.4, reason: UNSURE }, `${HANDED} with confidence 0.4: ${UNSURE}`],
  ['an escalation', { escalate: true, reason: UNSURE }, `${HANDED} with confidence 0.85: ${UNSURE}`],
  ['an answer that fails the checks', { option: 5 }, 'alex answers this without cto.'],
];

describe('Engine handing a question from an agent decider to its owner', () => {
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

  async function handOver(answer: Partial<AgentAnswer>) {
    await engine(ASKED).ask(retries);
    await (await agentInbox(repo.root)).answer(ID, agentAnswer(ANSWERED, answer));
    return engine(LATER).sync();
  }

  it.each(handedOver)('hands %s to the owner in the local inbox', async (_, answer, said) => {
    setUp();

    const { recorded } = await handOver(answer);

    expect(recorded).toEqual([]);
    const [ticket] = await openTickets(repo.root);
    expect(ticket).toMatchObject({ id: ID, decider: 'alex', transport: 'local' });
    expect(ticket?.because).toBe(`${ROUTE}. ${said}`);
    expect(ticket?.recommendation).toBe(1);
    expect(await (await agentInbox(repo.root)).questions('cto')).toEqual([]);
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'assumed', decidedBy: 'agent', awaiting: 'alex' });
  });

  it('leaves out of the question what an answer that fails the checks said', async () => {
    setUp(SLACK);
    const reason = `Use the key ${['sk', 'ant', 'api03', 'a'.repeat(24)].join('-')} for the provider.`;

    await handOver({ reason });

    const [ticket] = await openTickets(repo.root);
    expect(ticket?.agentAnswer).toBeUndefined();
    expect(slack.messages()[0]?.text).not.toContain('provider');
  });

  it('keeps a blocking question waiting for the owner inside the call after the hand-over', async () => {
    setUp();
    const clock = fakeClock(ASKED, async (elapsed) => {
      if (elapsed === 2_000) await (await agentInbox(repo.root)).answer(ID, agentAnswer(ANSWERED, { escalate: true }));
    });

    const result = await repo.engine(clock).ask({ ...retries, priority: 'blocking' });

    expect(result).toMatchObject({ status: 'pending', ticket: { decider: 'alex', transport: 'local' } });
    expect(result.status === 'pending' && result.route).toMatchObject({ decider: { key: 'alex' }, agent: undefined });
  });
});
