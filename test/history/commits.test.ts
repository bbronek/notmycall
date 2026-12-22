import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DecisionLog, renderDecision } from '../../src/decisions.js';
import { git } from '../../src/git.js';
import { commitsOf } from '../../src/history.js';
import type { Decision } from '../../src/types.js';
import { isolateFromGit } from '../engine/repo.js';
import { createRepo } from '../git-repo.js';
import { removeFolder } from '../remove-folder.js';

isolateFromGit();

const assumed: Decision = {
  id: '2027-01-12-guest-checkout',
  status: 'assumed',
  question: 'Should guests be able to check out without an account?',
  decision: 'Yes, email only.',
  paths: ['app/checkout/cart.rb'],
  awaiting: 'priya',
  decidedBy: 'agent',
  via: 'agent',
  askedAt: '2027-01-12T10:00:00Z',
  decidedAt: '2027-01-12T10:00:00Z',
};
const decided: Decision = { ...assumed, status: 'decided', decision: 'No, account required.', decidedBy: 'priya' };
const lookalike: Decision = { ...decided, id: '2027-01-12-guest-checkout-2', paths: ['app/search/box.rb'] };

const handWritten = [
  '---',
  'question: Which search engine do we use?',
  'decision: Postgres full-text search.',
  '---',
  '',
].join('\n');

function archive(...records: Decision[]): string {
  const entries = records.flatMap(({ id, question }) => [`  - id: ${id}`, `    question: ${question}`]);
  return ['---', 'archive: 2027', 'decisions:', ...entries, '---', ''].join('\n');
}

describe('commitsOf', { timeout: 30_000 }, () => {
  let repo: ReturnType<typeof createRepo>;

  afterEach(() => {
    repo.remove();
  });

  function commit(date: string, message: string) {
    repo.git('add', '--all');
    const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
    repo.git(...identity, 'commit', '--quiet', '--date', date, '--message', message);
  }

  function history() {
    repo = createRepo();
    repo.write('app/checkout/cart.rb', 'class Cart\nend\n');
    repo.write(`decisions/${assumed.id}.md`, renderDecision(assumed));
    commit('2027-01-12T10:00:00Z', 'Let guests check out');
    repo.write(`decisions/${assumed.id}.md`, renderDecision(decided));
    commit('2027-01-13T10:00:00Z', 'Record the answer on guest checkout');
    repo.write('app/checkout/cart.rb', 'class Cart\n  ACCOUNT_REQUIRED = true\nend\n');
    commit('2027-01-14T10:00:00Z', 'Require an account in the cart');
    repo.write('app/search/box.rb', 'class Box\nend\n');
    repo.write(`decisions/${lookalike.id}.md`, renderDecision(lookalike));
    repo.write('decisions/search-engine.md', handWritten);
    commit('2027-01-15T10:00:00Z', 'Add the search box');
    repo.git('rm', '--quiet', `decisions/${assumed.id}.md`);
    repo.write(`decisions/2027/01/${assumed.id}.md`, renderDecision(decided));
    commit('2027-02-01T10:00:00Z', 'File decisions by year and month');
    repo.git('rm', '--quiet', `decisions/2027/01/${assumed.id}.md`);
    repo.write('decisions/archive/2027.md', archive(decided));
    commit('2027-03-01T10:00:00Z', 'Compact old decisions');
    repo.write('decisions/archive/2027.md', archive(decided, lookalike));
    commit('2027-03-02T10:00:00Z', 'Compact the lookalike');
    return { git, root: repo.git('rev-parse', '--show-toplevel').trim(), decisionsDir: 'decisions' };
  }

  const subjects = (commits: { subject: string }[] | undefined) => commits?.map(({ subject }) => subject);

  it('follows a decision the log filed in its month folder and then compacted into the archive', async () => {
    repo = createRepo();
    const root = repo.git('rev-parse', '--show-toplevel').trim();
    const state = mkdtempSync(join(tmpdir(), 'notmycall-'));
    try {
      const decisionLog = new DecisionLog(root, state, 'decisions');
      repo.write('app/checkout/cart.rb', 'class Cart\nend\n');
      decisionLog.write(assumed);
      commit('2027-01-12T10:00:00Z', 'Let guests check out');
      decisionLog.write(decided);
      commit('2027-01-13T10:00:00Z', 'Record the answer on guest checkout');
      decisionLog.supersede(decided.id, lookalike.id);
      decisionLog.compact(new Date('2027-03-01T10:00:00Z'));
      commit('2027-03-01T10:00:00Z', 'Compact old decisions');
      const compacted = decisionLog.get(decided.id)!;
      expect(compacted.file).toBe('decisions/archive/2027.md');
      const found = await commitsOf(compacted, { git, root, decisionsDir: 'decisions' });
      expect(subjects(found?.wrote)).toEqual([
        'Let guests check out',
        'Record the answer on guest checkout',
        'Compact old decisions',
      ]);
    } finally {
      removeFolder(state);
    }
  });

  it('follows a hand-written decision by its file, and finds nothing behind one not yet committed', async () => {
    const context = history();
    const search: Decision = {
      id: 'search-engine',
      status: 'decided',
      question: 'Which search engine do we use?',
      decision: 'Postgres full-text search.',
      decidedBy: 'unknown',
      via: 'file',
      decidedAt: '2027-01-15T10:00:00Z',
      file: 'decisions/search-engine.md',
    };
    expect(subjects((await commitsOf(search, context))?.wrote)).toEqual(['Add the search box']);
    expect(await commitsOf({ ...decided, id: '2027-04-01-new' }, context)).toEqual({ wrote: [], builtOn: [] });
  });
});

