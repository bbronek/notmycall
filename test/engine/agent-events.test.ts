import { afterEach, describe, expect, it } from 'vitest';
import { readEvents, stateDir } from '../../src/state.js';
import type { AgentAnswer } from '../../src/types.js';
import { agentAnswer, agentInbox, ASKED, ID, peopleAndAgents, retries } from './agents.js';
import { engineRepo, fakeClock, isolateFromGit } from './repo.js';

isolateFromGit();

const ANSWERED = '2027-03-02T10:14:03Z';
const LATER = '2027-03-02T10:20:00Z';
const TOO_LATE = '2027-03-02T10:23:41Z';
const CONFIRMED = '2027-03-02T11:02:00Z';

const AGENT_EVENTS = new Set([
  'agent_asked',
  'agent_answered',
  'handed_over',
  'confirmed',
  'overturned',
  'agent_late',
  'loop_refused',
]);

describe('Engine logging what agent deciders answer and hand over', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  const engine = (at: string) => repo.engine(fakeClock(at));

  async function agentEvents() {
    const events = await readEvents(await stateDir(repo.root));
    return events.filter(({ event }) => AGENT_EVENTS.has(event)).map(({ at: _, ...event }) => event);
  }

  async function answered(answer: Partial<AgentAnswer> = {}, cto?: string) {
    repo = engineRepo(peopleAndAgents(cto));
    await engine(ASKED).ask(retries);
    await (await agentInbox(repo.root)).answer(ID, agentAnswer(ANSWERED, answer));
    await engine(LATER).sync();
  }

  const asked = { event: 'agent_asked', id: ID, priority: 'can-wait', askedBy: 'dev-1', decider: 'cto' };

  it('logs the question an agent decider takes and the answer it gives', async () => {
    await answered();

    expect(await agentEvents()).toEqual([
      asked,
      { ...asked, event: 'agent_answered', assumedBy: 'cto' },
    ]);
  });

  it.each([
    ['unsure', { confidence: 0.5 }],
    ['escalate', { escalate: true }],
    ['invalid', { option: 7 }],
  ] as const)('logs a hand-over with the cause %s', async (cause, answer) => {
    await answered(answer);

    expect(await agentEvents()).toEqual([asked, { ...asked, event: 'handed_over', cause }]);
  });

  it.each([
    ['confirmed', 0],
    ['overturned', 1],
  ] as const)('logs that the owner %s the answer', async (event, option) => {
    await answered();

    await engine(CONFIRMED).answer(ID, { option, by: 'alex' });

    expect((await agentEvents()).at(-1)).toEqual({ ...asked, event, decider: 'alex', assumedBy: 'cto' });
  });

  it('refuses an answer after the hand-over and logs it as late', async () => {
    repo = engineRepo(peopleAndAgents());
    await engine(ASKED).ask(retries);
    await engine(TOO_LATE).sync();

    const late = engine(TOO_LATE).answerAsAgent(ID, agentAnswer(TOO_LATE));

    await expect(late).rejects.toThrow('alex');
    expect((await agentEvents()).at(-1)).toEqual({ ...asked, event: 'agent_late' });
  });

  it('refuses an answer that fails the checks and keeps nothing, so the agent can answer again', async () => {
    repo = engineRepo(peopleAndAgents());
    await engine(ASKED).ask(retries);

    const invalid = engine(ANSWERED).answerAsAgent(ID, agentAnswer(ANSWERED, { option: 7, reason: '' }));

    await expect(invalid).rejects.toThrow(/^option: .*\nreason: /);
    expect(await (await agentInbox(repo.root)).read(ID)).toBeNull();
    await engine(ANSWERED).answerAsAgent(ID, agentAnswer(ANSWERED));
    expect(await (await agentInbox(repo.root)).read(ID)).toMatchObject({ by: 'cto', option: 0 });
  });
});
