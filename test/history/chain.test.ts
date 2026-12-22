import { describe, expect, it } from 'vitest';
import { supersedeChain } from '../../src/history.js';
import type { Decision } from '../../src/types.js';
import { isolateFromGit } from '../engine/repo.js';
import { decision as made } from './decision.js';

isolateFromGit();

const decision = (id: string, fields: Partial<Decision> = {}) => made(id, { decidedBy: 'priya', ...fields });

const first = decision('2027-01-05-search-engine', { status: 'superseded', supersededBy: '2027-02-01-search-engine' });
const second = decision('2027-02-01-search-engine', { status: 'superseded' });
const third = decision('2027-03-01-search-engine', { supersedes: second.id, decidedBy: 'sam' });

const ids = (chain: Decision[]) => chain.map(({ id }) => id);

describe('supersedeChain', () => {
  it('stops where a hand-edited chain loops back on itself', () => {
    const looped = [{ ...first, supersedes: third.id }, second, third];
    expect(ids(supersedeChain(second.id, looped)).sort()).toEqual([first.id, second.id, third.id]);
  });
});

