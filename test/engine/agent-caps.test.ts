import { afterEach, describe, expect, it } from 'vitest';
import type { AskRequest } from '../../src/types.js';
import { ASKED, openTickets, peopleAndAgents, retries } from './agents.js';
import { engineRepo, fakeClock, isolateFromGit } from './repo.js';

isolateFromGit();

const ROUTE = 'tech-lead decides architecture, and cto answers first for alex';

const questions: AskRequest[] = ['webhook retries', 'queue backoff', 'cache expiry', 'search index', 'image resizing'].map(
  (title) => ({ ...retries, question: `How should ${title} work?`, title, confirmNew: true }),
);

function hoursAfterAsking(hours: number): string {
  return new Date(Date.parse(ASKED) + hours * 3_600_000).toISOString();
}

describe('Engine with an agent decider at its cap', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  const engine = (at = ASKED) => repo.engine(fakeClock(at));

  async function ask(count: number) {
    const results = [];
    for (const [second, question] of questions.slice(0, count).entries()) {
      const asked = new Date(Date.parse(ASKED) + second * 1000).toISOString();
      results.push(await engine(asked).ask(question));
    }
    return results;
  }

  async function deciders() {
    return (await openTickets(repo.root)).map(({ title, decider }) => [title, decider]);
  }

  it('sends the third open question past max_open to the owner', async () => {
    repo = engineRepo(peopleAndAgents('{ owner: alex, roles: [tech-lead], max_open: 2 }'));

    const [, , third] = await ask(3);

    const because = `${ROUTE}. cto already holds 2 open questions, so alex answers this.`;
    expect(third).toMatchObject({ status: 'assumed', route: { decider: { key: 'alex' }, because } });
    expect(third?.status === 'assumed' && third.route?.agent).toBeUndefined();
    expect(await deciders()).toEqual([
      ['webhook retries', 'cto'],
      ['queue backoff', 'cto'],
      ['cache expiry', 'alex'],
    ]);
    const [, , ticket] = await openTickets(repo.root);
    expect(ticket).toMatchObject({ transport: 'local', because });
  });

  it('sends the fourth question in 24 hours past max_per_day to the owner', async () => {
    repo = engineRepo(peopleAndAgents('{ owner: alex, roles: [tech-lead], max_per_day: 3 }'));
    await ask(3);
    await engine(hoursAfterAsking(1)).sync();

    const result = await engine(hoursAfterAsking(23.9)).ask(questions[3]!);

    const because = `${ROUTE}. cto has taken 3 questions in the last 24 hours, so alex answers this.`;
    expect(result).toMatchObject({ status: 'assumed', route: { decider: { key: 'alex' }, because } });
    expect((await openTickets(repo.root)).at(-1)).toMatchObject({ title: 'search index', decider: 'alex', because });
  });
});
