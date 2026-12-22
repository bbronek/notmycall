import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stateDir, TicketStore } from '../../src/state.js';
import type { AskRequest } from '../../src/types.js';
import { decisionFile, engineRepo, fakeClock, isolateFromGit } from './repo.js';

isolateFromGit();

const ASKED = '2027-01-12T10:00:00Z';
const example = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'example.yml'), 'utf8');
const TOPICS = ['guest checkout', 'gift cards', 'saved carts', 'order notes', 'coupon codes'];

function checkout(topic: string, priority: AskRequest['priority'] = 'can-wait'): AskRequest {
  return {
    question: `Should checkout offer ${topic}?`,
    title: topic,
    options: ['Yes', 'No'],
    recommendation: 0,
    paths: ['app/checkout/cart.rb'],
    priority,
    confirmNew: true,
    ...(priority === 'urgent' ? { whyUrgent: 'Guests cannot pay right now.' } : {}),
  };
}

describe('the open-question cap', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  async function openTickets(): Promise<Array<[string, string]>> {
    const tickets = await new TicketStore(await stateDir(repo.root)).list();
    return tickets.map(({ decider, priority }) => [decider, priority]);
  }

  it('refuses the sixth open can-wait question for one decider with advice, and still delivers an urgent one', async () => {
    repo = engineRepo(example);
    const engine = repo.engine(fakeClock(ASKED));
    for (const topic of TOPICS) {
      expect(await engine.ask(checkout(topic))).toMatchObject({ status: 'assumed' });
    }

    expect(await engine.ask(checkout('tip jar'))).toEqual({
      status: 'refused',
      reason: 'limit',
      messages: ['priority: priya already has 5 open can-wait questions, the most limits.open_per_decider allows.'],
      next: 'Batch your questions, or record an fyi assumption.',
      openFollowUps: [],
    });
    expect(existsSync(join(repo.root, decisionFile('2027-01-12-tip-jar')))).toBe(false);
    expect(await openTickets()).toHaveLength(5);

    expect(await engine.ask(checkout('tip jar', 'fyi'))).toMatchObject({ status: 'assumed' });
    expect(await engine.ask(checkout('tip jar', 'blocking'))).toMatchObject({ status: 'pending' });
    expect(await engine.ask(checkout('tip jar', 'urgent'))).toMatchObject({ status: 'pending' });
    expect(await openTickets()).toEqual([
      ...Array.from({ length: 5 }, () => ['priya', 'can-wait']),
      ['priya', 'blocking'],
      ['priya', 'urgent'],
    ]);
  });
});
