import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stateDir } from '../../src/state.js';
import { text } from '../../src/texts.js';
import { engineRepo, fakeClock, isolateFromGit } from './repo.js';

isolateFromGit();

const DECIDED = '2027-01-12T10:24:10Z';
const LATER = '2027-01-14T08:30:00Z';
const ID = '2027-01-12-guest-checkout';
const example = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'example.yml'), 'utf8');

describe('Engine.find', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  async function events(): Promise<Array<Record<string, string>>> {
    const log = readFileSync(join(await stateDir(repo.root), 'events.jsonl'), 'utf8');
    return log.trim().split('\n').map((line) => JSON.parse(line));
  }

  it('finds a decision by area and kind with no words in common, asks nobody, and logs each search', async () => {
    repo = engineRepo(example);
    await repo.engine(fakeClock(DECIDED)).record({
      question: 'Should guests be able to check out without an account?',
      decision: 'No, account required.',
      saidBy: 'priya',
      title: 'guest checkout',
      kind: 'scope',
      paths: ['app/checkout/cart.rb'],
    });
    const engine = repo.engine(fakeClock(LATER));

    const query = { topic: 'coupon stacking', kind: 'scope', paths: ['app\\checkout\\coupons.rb'], askedBy: 'codex' };
    expect(await engine.find(query)).toEqual({
      status: 'found',
      decisions: [
        {
          id: ID,
          state: 'decided',
          question: 'Should guests be able to check out without an account?',
          decision: 'No, account required.',
          decidedBy: 'priya',
          decidedAt: DECIDED,
          file: `decisions/2027/01/${ID}.md`,
          reviewDue: false,
          score: 4,
        },
      ],
      next: text('next.found'),
      openFollowUps: [],
    });
    expect(await engine.find({ topic: 'coupon stacking' })).toEqual({
      status: 'none',
      decisions: [],
      next: text('next.none'),
      openFollowUps: [],
    });
    expect((await events()).slice(1)).toEqual([
      { at: LATER, event: 'find', id: ID, asked_by: 'codex' },
      { at: LATER, event: 'find', asked_by: 'agent' },
    ]);
  });
});
