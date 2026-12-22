import { afterEach, describe, expect, it } from 'vitest';
import { checkBranch, undecidedAreas } from '../../src/ci.js';
import { renderDecision } from '../../src/decisions.js';
import { git } from '../../src/git.js';
import type { Area, Decision } from '../../src/types.js';
import { isolateFromGit } from '../engine/repo.js';
import { createRepo } from '../git-repo.js';
import { decision } from '../history/decision.js';

isolateFromGit();

const checkout: Area = { name: 'checkout', paths: ['app/checkout/**'], owner: 'priya' };
const search: Area = { name: 'search', paths: ['app/search/**'], owner: 'sam' };
const billing: Area = { name: 'billing', paths: ['app/billing/**', 'db/billing/**'], owner: 'alex' };
const areas = [checkout, search, billing];

describe('undecidedAreas', { timeout: 30_000 }, () => {
  let repo: ReturnType<typeof createRepo>;

  afterEach(() => repo.remove());

  function record(written: Decision, dir = 'decisions') {
    repo.write(`${dir}/2027/03/${written.id}.md`, renderDecision(written));
  }

  async function branch(changes: () => void, decisionsDir = 'decisions', decisions: Decision[] = []) {
    repo = createRepo();
    repo.write('README.md', '# Shop\n');
    repo.commit('Start');
    repo.git('branch', '--move', 'main');
    repo.git('checkout', '--quiet', '-b', 'work');
    changes();
    repo.commit('Work');
    const context = { git, root: repo.git('rev-parse', '--show-toplevel').trim(), decisionsDir };
    return { check: await checkBranch('main', decisions, context), context };
  }

  it('counts a decision for an area by its paths, by the areas it names or by a kind that is the area', async () => {
    const byPath = decision('2027-03-01-cart-limit', { paths: ['app/checkout/cart.rb'] });
    const byFolder = decision('2027-03-02-ranking', { paths: ['app/search'] });
    const byArea = decision('2027-03-03-invoice-numbers', { areas: ['billing'] });
    const byKind = decision('2027-03-04-search-index', { kind: 'search' });
    const elsewhere = decision('2027-03-05-logging', { paths: ['lib/log.rb'], kind: 'architecture' });
    const changes = (written: Decision[]) => () => {
      repo.write('app/checkout/pay.rb', 'pay\n');
      repo.write('app/search/rank.rb', 'rank\n');
      repo.write('app/billing/invoice.rb', 'invoice\n');
      for (const one of written) record(one);
    };

    const decided = await branch(changes([byPath, byFolder, byArea]), 'decisions', [byPath, byFolder, byArea]);
    expect(undecidedAreas(decided.check, areas, areas, 'decisions')).toEqual([]);
    repo.remove();

    const kinds = await branch(changes([byKind, elsewhere]), 'decisions', [byKind, elsewhere]);
    expect(undecidedAreas(kinds.check, areas, areas, 'decisions').map(({ area }) => area)).toEqual([
      'checkout',
      'billing',
    ]);
  });

  it('gives each file to the one area routing gives it', async () => {
    const everything: Area = { name: 'everything', paths: ['**'], owner: 'jordan' };
    const { check } = await branch(() => {
      repo.write('app/checkout/pay.rb', 'pay\n');
      repo.write('lib/money.rb', 'money\n');
    });

    expect(undecidedAreas(check, [everything, checkout], [everything], 'decisions')).toEqual([
      { area: 'everything', owner: 'jordan', files: ['lib/money.rb'] },
    ]);
  });

  it('leaves the decisions folder out of the files a branch changes, written with either separator', async () => {
    const everything: Area = { name: 'everything', paths: ['**'], owner: 'jordan' };
    const answered = decision('2027-03-01-cart-limit');
    const { check } = await branch(() => record(answered, 'docs/decisions'), 'docs\\decisions', [answered]);

    expect(undecidedAreas(check, [everything], [everything], 'docs\\decisions')).toEqual([]);
  });
});
