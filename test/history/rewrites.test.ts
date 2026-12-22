import { afterEach, describe, expect, it } from 'vitest';
import { renderDecision } from '../../src/decisions.js';
import { git } from '../../src/git.js';
import { branchChanges, commitsOf, decisionsBetween, parseRange, why } from '../../src/history.js';
import type { Decision } from '../../src/types.js';
import { isolateFromGit } from '../engine/repo.js';
import { createRepo } from '../git-repo.js';
import { decision } from './decision.js';

isolateFromGit();

const assumed = decision('2027-01-12-guest-checkout', {
  status: 'assumed',
  question: 'Can guests check out?',
  decision: 'Yes, email only',
  decidedBy: 'agent',
  via: 'agent',
  awaiting: 'priya',
  paths: ['app/checkout/cart.rb'],
});
const decided: Decision = { ...assumed, status: 'decided', decision: 'No, account required', decidedBy: 'priya' };
const file = `decisions/2027/01/${assumed.id}.md`;

const subjects = (commits: { subject: string }[] | undefined) => commits?.map(({ subject }) => subject);
const ids = (decisions: Decision[]) => decisions.map(({ id }) => id);

describe('decision history after git rewrites it', { timeout: 30_000 }, () => {
  let repo: ReturnType<typeof createRepo>;

  afterEach(() => {
    repo.remove();
  });

  function commit(date: string, message: string) {
    repo.git('add', '--all');
    repo.git('commit', '--quiet', '--date', date, '--message', message);
  }

  function branch() {
    repo = createRepo();
    repo.git('config', 'user.name', 'Test');
    repo.git('config', 'user.email', 'test@example.com');
    repo.write('app/checkout/cart.rb', 'class Cart\nend\n');
    repo.write('decisions/README.md', 'One file per decision.\n');
    commit('2027-01-10T10:00:00Z', 'Start');
    repo.git('branch', '--move', 'main');
    repo.git('checkout', '--quiet', '-b', 'guests');
    repo.write(file, renderDecision(assumed));
    commit('2027-01-12T10:00:00Z', 'Ask about guest checkout');
    repo.write(file, renderDecision(decided));
    repo.write('app/checkout/cart.rb', 'class Cart\n  ACCOUNT_REQUIRED = true\nend\n');
    commit('2027-01-13T10:00:00Z', 'Require an account in the cart');
    repo.git('checkout', '--quiet', 'main');
    repo.write('README.md', 'A shop.\n');
    commit('2027-01-14T10:00:00Z', 'Describe the shop');
    return { git, root: repo.git('rev-parse', '--show-toplevel').trim(), decisionsDir: 'decisions' };
  }

  it('reads a rebased branch from its new commits', async () => {
    const context = branch();
    repo.git('checkout', '--quiet', 'guests');
    repo.git('rebase', '--quiet', 'main');
    const rebased = repo.git('rev-parse', 'HEAD').trim();

    expect(ids((await branchChanges('main', [decided], context)).added)).toEqual([assumed.id]);
    const diff = await decisionsBetween(parseRange('main...'), context);
    expect(diff.changes.map(({ change, decision: { id } }) => [change, id])).toEqual([['added', assumed.id]]);
    const commits = await commitsOf({ ...decided, file }, context);
    expect(subjects(commits?.wrote)).toEqual(['Ask about guest checkout', 'Require an account in the cart']);
    expect(commits?.wrote[1]?.sha).toBe(rebased);
    const path = await why('app/checkout/cart.rb', [decided], [], context);
    expect(path.commits[0]).toMatchObject({ sha: rebased, decisions: [assumed.id] });
  });

  it('reads a squash merge as the one commit that recorded the decision', async () => {
    const context = branch();
    repo.git('merge', '--squash', '--quiet', 'guests');
    commit('2027-01-15T10:00:00Z', 'Require an account at checkout (#12)');
    repo.git('branch', '--quiet', '-D', 'guests');

    const diff = await decisionsBetween(parseRange('HEAD~1..HEAD'), context);
    expect(diff.changes.map(({ change, decision }) => [change, decision.id, decision.status])).toEqual([
      ['added', assumed.id, 'decided'],
    ]);
    const commits = await commitsOf({ ...decided, file }, context);
    expect(subjects(commits?.wrote)).toEqual(['Require an account at checkout (#12)']);
    const path = await why('app/checkout/cart.rb', [decided], [], context);
    expect(path.commits.map(({ subject, decisions }) => [subject, decisions])).toEqual([
      ['Require an account at checkout (#12)', [assumed.id]],
      ['Start', []],
    ]);
  });

  it('follows a decision file and a code file that were renamed', async () => {
    const context = branch();
    repo.git('merge', '--quiet', '--no-edit', 'guests');
    repo.git('tag', 'before');
    repo.git('mv', 'decisions/2027', 'decisions/filed');
    repo.git('mv', 'app/checkout', 'app/basket');
    commit('2027-02-01T10:00:00Z', 'Rename the checkout to the basket');
    const moved = 'decisions/filed/01/2027-01-12-guest-checkout.md';

    const diff = await decisionsBetween(parseRange('before..HEAD'), context);
    expect(diff.changes).toEqual([]);
    expect(diff.moved).toEqual([{ id: assumed.id, fromFile: file, toFile: moved }]);
    const commits = await commitsOf({ ...decided, file: moved }, context);
    expect(subjects(commits?.wrote)).toEqual([
      'Ask about guest checkout',
      'Require an account in the cart',
      'Rename the checkout to the basket',
    ]);
    const path = await why('app/basket/cart.rb', [decided], [], context);
    expect(path.commits.find(({ subject }) => subject === 'Require an account in the cart')?.decisions).toEqual([
      assumed.id,
    ]);
  });
});
