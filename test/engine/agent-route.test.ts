import { afterEach, describe, expect, it } from 'vitest';
import { FakeSlack } from '../transports/fake-slack.js';
import { agentInbox, ASKED, ID, openTickets, peopleAndAgents, retries, SLACK } from './agents.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const LATER = '2027-03-02T10:20:00Z';

describe('Engine with an agent decider on the route', () => {
  let repo: ReturnType<typeof engineRepo>;
  let slack: FakeSlack;

  afterEach(() => {
    repo.remove();
  });

  function setUp(config: string) {
    repo = engineRepo(config);
    slack = new FakeSlack();
  }

  const engine = (at: string) => repo.engine(fakeClock(at), repo.root, slack);

  it('sends a question to the agent decider its route names, and nothing to Slack', async () => {
    setUp(peopleAndAgents(undefined, SLACK));

    const result = await engine(ASKED).ask(retries);

    expect(result.status).toBe('assumed');
    const [ticket] = await (await agentInbox(repo.root)).questions('cto');
    expect(ticket).toMatchObject({ id: ID, decider: 'cto', transport: 'agent' });
    expect(ticket?.because).toBe('tech-lead decides architecture, and cto answers first for alex');
    expect(slack.messages()).toEqual([]);
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'assumed', decidedBy: 'agent', awaiting: 'alex' });
  });

  it.each([
    ['a kind for people only', { kind: 'security' }],
    ['an area for people only', { paths: ['app/billing/invoice.rb'] }],
    ['an urgent question', { priority: 'urgent' as const, whyUrgent: 'Webhooks fail in production right now.' }],
  ])('keeps %s away from the agent decider', async (_, change) => {
    setUp(peopleAndAgents());

    await repo.engine(fakeClock(ASKED)).ask({ ...retries, ...change });

    const [ticket] = await openTickets(repo.root);
    expect(ticket?.transport).toBe('local');
    expect(ticket?.decider).not.toBe('cto');
    expect(ticket?.because).toMatch(/(without|past) cto/);
  });

  it('keeps an fyi note in the inbox of the owner, not the agent decider', async () => {
    setUp(peopleAndAgents(undefined, '\npriorities:\n  fyi: { file: false }\n'));

    await engine(ASKED).ask({ ...retries, priority: 'fyi' });

    const [ticket] = await openTickets(repo.root);
    expect(ticket).toMatchObject({ decider: 'alex', transport: 'local' });
    expect(ticket?.because).toBe(
      'tech-lead decides architecture, and cto answers first for alex. alex answers this without cto.',
    );
  });

  it('sends a question that reopens a decision to the owner, not the agent decider', async () => {
    setUp(peopleAndAgents());
    const question = 'How often are webhooks retried?';
    const recorded = await engine(ASKED).record({ question, decision: 'Five times', saidBy: 'alex' });
    const supersedes = recorded.status === 'recorded' ? recorded.decision.id : undefined;

    const result = await engine(LATER).ask({ ...retries, supersedes, confirmNew: true });

    expect(result).toMatchObject({ status: 'assumed' });
    const [ticket] = await openTickets(repo.root);
    expect(ticket).toMatchObject({ decider: 'alex', transport: 'local' });
    expect(ticket?.because).toBe(
      'tech-lead decides architecture, and cto answers first for alex. ' +
        'Reopening a decision is for people, so alex answers without cto.',
    );
  });

  it('hands a waiting question to the owner in Slack once NOTMYCALL.yml drops the agent decider', async () => {
    setUp(peopleAndAgents(undefined, SLACK));
    await engine(ASKED).ask(retries);
    repo.write('NOTMYCALL.yml', peopleAndAgents('{ owner: alex, roles: [founder] }', SLACK));

    await engine(LATER).sync();

    const [ticket] = await openTickets(repo.root);
    expect(ticket).toMatchObject({ decider: 'alex', transport: 'slack', ref: { channel: 'C0123456789' } });
    expect(ticket?.because).toBe('tech-lead decides architecture, and alex is first with that role');
    expect(slack.messages()).toHaveLength(1);
    expect(await (await agentInbox(repo.root)).questions('cto')).toEqual([]);
  });
});
