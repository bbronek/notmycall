import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import { parseAction, readOverview, runAction } from '../../src/ui/actions.js';
import { agentAnswer, agentInbox, ASKED, ID, openTickets, peopleAndAgents, retries } from '../engine/agents.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from '../engine/repo.js';

isolateFromGit();

const ANSWERED = '2027-03-02T10:14:03Z';
const LATER = '2027-03-02T10:20:00Z';

describe('actions from the local page', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  const engine = (at: string) => repo.engine(fakeClock(at));
  const act = (body: unknown, { me }: { me?: string } = { me: 'alex' }) =>
    runAction(parseAction(body), { engine: engine(LATER), cwd: repo.root, me });

  async function agentAnswered() {
    repo = engineRepo(peopleAndAgents());
    await engine(ASKED).ask(retries);
    await (await agentInbox(repo.root)).answer(ID, agentAnswer(ANSWERED));
    await engine(LATER).sync();
  }

  async function asked() {
    repo = engineRepo(peopleAndAgents());
    await engine(ASKED).ask({ ...retries, kind: 'security', priority: 'blocking' });
  }

  it('confirms the answer of an agent decider as its owner', async () => {
    await agentAnswered();

    const said = await act({ action: 'confirm', id: ID });

    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'decided', decidedBy: 'alex', chosen: 0 });
    expect(readDecision(repo.root, ID)?.overturned).toBeFalsy();
    expect(said).toBe(text('ui.confirmed', { file: `decisions/2027/03/${ID}.md` }));
  });

  it('refuses to confirm what no agent answered', async () => {
    await asked();

    await expect(act({ action: 'confirm', id: ID })).rejects.toThrow(text('ui.confirm_missing', { id: ID }));
  });

  it('answers an open question in the words of the person viewing', async () => {
    await asked();

    await act({ action: 'answer', id: ID, text: 'Four times, with backoff' });

    expect(readDecision(repo.root, ID)).toMatchObject({ decision: 'Four times, with backoff', decidedBy: 'alex' });
  });

  it('warns when the answer holds what looks like a secret', async () => {
    await asked();

    const said = await act({ action: 'answer', id: ID, text: `Log in with ${['pass', 'word=hunter22'].join('')}` });

    expect(said).toContain(text('cli.answer_secret', { file: `decisions/2027/03/${ID}.md` }));
  });

  it('lets only the decider answer, through the rules of the engine', async () => {
    await asked();

    await expect(act({ action: 'answer', id: ID, option: 0 }, { me: 'priya' })).rejects.toThrow(
      text('error.answer_person', { id: ID, person: 'priya', decider: 'alex' }),
    );
  });

  it('defers and then withdraws an open question', async () => {
    await asked();

    await act({ action: 'defer', id: ID, reason: 'Waiting on the provider' });
    expect((await openTickets(repo.root))[0]?.deferred).toMatchObject({
      by: 'alex',
      reason: 'Waiting on the provider',
    });

    await act({ action: 'cancel', id: ID });
    expect(await openTickets(repo.root)).toEqual([]);
  });

  it('refuses every action when the page acts as nobody', async () => {
    await asked();

    await expect(act({ action: 'cancel', id: ID }, {})).rejects.toThrow(
      text('ui.read_only', { variable: 'NOTMYCALL_USER' }),
    );
    expect(await openTickets(repo.root)).toHaveLength(1);
  });

  it.each([
    ['no object', 'confirm'],
    ['an unknown action', { action: 'reassign', id: ID }],
    ['no id', { action: 'cancel' }],
    ['a negative option', { action: 'answer', id: ID, option: -1 }],
    ['an id that is not text', { action: 'cancel', id: 7 }],
  ])('refuses a body with %s', (_, body) => {
    expect(() => parseAction(body)).toThrow(text('ui.action_invalid'));
  });

  it('reads the open questions, the agent answers and the decisions for the page', async () => {
    await agentAnswered();

    const shown = await readOverview(engine(LATER), repo.root, 'alex', new Date(LATER));

    expect(shown.agentAnswers.map(({ id, awaiting }) => [id, awaiting])).toEqual([[ID, 'alex']]);
    expect(shown.questions).toEqual([]);
    expect(shown).toMatchObject({ me: 'alex', readOnly: false });
  });
});
