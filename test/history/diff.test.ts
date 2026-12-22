import { afterEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { renderDecision } from '../../src/decisions.js';
import { git } from '../../src/git.js';
import { type DecisionDiff, decisionsBetween, parseRange } from '../../src/history.js';
import { toFields } from '../../src/record.js';
import { text } from '../../src/texts.js';
import type { Decision } from '../../src/types.js';
import { isolateFromGit } from '../engine/repo.js';
import { createRepo } from '../git-repo.js';
import { decision as made } from './decision.js';

isolateFromGit();

const decision = (id: string, fields: Partial<Decision> = {}) => made(id, { decidedBy: 'priya', ...fields });
const assumed = { status: 'assumed', decidedBy: 'agent', via: 'agent', awaiting: 'priya' } as const;
const options = { options: ['Yes, email only', 'No, account required'], assumed: 0 };

const trialLength = decision('2027-01-05-trial-length');
const guestCheckout = decision('2027-01-12-guest-checkout', { ...assumed, ...options, decision: 'Yes, email only' });
const receiptEmail = decision('2027-01-13-receipt-email', { ...assumed, decision: 'From the shop address' });
const searchEngine = decision('2027-01-14-search-engine', { decidedBy: 'sam' });
const oldFyi = decision('2027-01-02-old-fyi', { priority: 'fyi' });
const dropped = decision('2027-01-03-dropped');
const ranking = decision('2027-02-01-ranking', { decidedBy: 'alex', supersedes: searchEngine.id });

const handWritten = '---\nquestion: Which queue do we use?\ndecision: The one Postgres gives us.\n---\n';

function archive(...records: Decision[]): string {
  return `---\n${stringify({ archive: 2027, decisions: records.map(toFields) })}---\n`;
}

const listed = ({ changes, moved }: DecisionDiff) => ({
  changes: changes.map(({ change, decision: { id } }) => [change, id]),
  moved: moved.map(({ id, fromFile, toFile }) => [id, fromFile, toFile]),
});

describe('decisionsBetween', { timeout: 30_000 }, () => {
  let repo: ReturnType<typeof createRepo>;

  afterEach(() => {
    repo.remove();
  });

  function record(file: string, written: Decision) {
    repo.write(`decisions/${file}`, renderDecision(written));
  }

  function release() {
    repo = createRepo();
    repo.write('decisions/README.md', 'One file per decision.\n');
    record(`${trialLength.id}.md`, trialLength);
    record(`${guestCheckout.id}.md`, guestCheckout);
    record(`${receiptEmail.id}.md`, receiptEmail);
    record(`${searchEngine.id}.md`, searchEngine);
    record(`${oldFyi.id}.md`, oldFyi);
    record(`${dropped.id}.md`, dropped);
    repo.write('decisions/queue.md', handWritten);
    repo.commit('Release 0.1');
    repo.git('tag', 'v0.1');
    record(`${guestCheckout.id}.md`, {
      ...guestCheckout,
      status: 'decided',
      decision: 'No, account required',
      chosen: 1,
      overturned: true,
      decidedBy: 'priya',
      via: 'inbox',
    });
    record(`${receiptEmail.id}.md`, { ...receiptEmail, status: 'decided', decidedBy: 'priya', via: 'inbox' });
    record(`${searchEngine.id}.md`, { ...searchEngine, status: 'superseded', supersededBy: ranking.id });
    record(`2027/02/${ranking.id}.md`, ranking);
    record(`${trialLength.id}.md`, { ...trialLength, reviewAfter: '2027-06-01' });
    repo.git('rm', '--quiet', `decisions/${dropped.id}.md`, `decisions/${oldFyi.id}.md`, 'decisions/queue.md');
    repo.write('decisions/archive/2027.md', archive(oldFyi));
    repo.write('decisions/2027/queue.md', handWritten);
    repo.commit('Release 0.2');
    repo.git('tag', 'v0.2');
    return { git, root: repo.git('rev-parse', '--show-toplevel').trim(), decisionsDir: 'decisions' };
  }

  it('names the decisions two tags differ on, and tells a move to a folder or the archive from a change', async () => {
    const found = await decisionsBetween(parseRange('v0.1..v0.2'), release());
    expect(listed(found)).toEqual({
      changes: [
        ['added', ranking.id],
        ['decided', receiptEmail.id],
        ['overturned', guestCheckout.id],
        ['superseded', searchEngine.id],
        ['changed', trialLength.id],
        ['removed', dropped.id],
      ],
      moved: [
        [oldFyi.id, `decisions/${oldFyi.id}.md`, 'decisions/archive/2027.md'],
        ['queue', 'decisions/queue.md', 'decisions/2027/queue.md'],
      ],
    });
    expect(found.fromCommit.sha).toBe(repo.git('rev-parse', 'v0.1').trim());
    expect(found.toCommit?.sha).toBe(repo.git('rev-parse', 'v0.2').trim());
  });

  it('compares from the commit where a branch left the base with three dots', async () => {
    const context = release();
    repo.git('checkout', '--quiet', '-b', 'pricing', 'v0.1');
    const pricing = decision('2027-02-03-pricing');
    record(`2027/02/${pricing.id}.md`, pricing);
    repo.commit('Decide on pricing');
    expect(listed(await decisionsBetween(parseRange('v0.2...pricing'), context)).changes).toEqual([
      ['added', pricing.id],
    ]);
    expect(listed(await decisionsBetween(parseRange('v0.2...'), context)).changes).toEqual([['added', pricing.id]]);
    expect(listed(await decisionsBetween(parseRange('v0.2..pricing'), context)).changes).toContainEqual([
      'removed',
      ranking.id,
    ]);
  });

  it('names a ref git does not know, and refuses one that reads as an option', async () => {
    const context = release();
    await expect(decisionsBetween(parseRange('v0.1..v9'), context)).rejects.toThrow(
      text('history.base_unknown', { base: 'v9' }),
    );
    await expect(decisionsBetween(parseRange('--output=x'), context)).rejects.toThrow(
      text('history.base_unknown', { base: '--output=x' }),
    );
  });

  it('reads a decisions folder whose name holds a space and letters beyond ASCII', async () => {
    repo = createRepo();
    repo.write('docs/our décisions/README.md', 'Decisions.\n');
    repo.commit('Start');
    repo.write(`docs/our décisions/2027/01/${trialLength.id}.md`, renderDecision(trialLength));
    repo.commit('Decide the trial length');
    const root = repo.git('rev-parse', '--show-toplevel').trim();
    const found = await decisionsBetween(parseRange('HEAD~1..HEAD'), { git, root, decisionsDir: 'docs/our décisions' });
    expect(listed(found).changes).toEqual([['added', trialLength.id]]);
    expect(found.changes[0]?.decision.file).toBe(`docs/our décisions/2027/01/${trialLength.id}.md`);
  });
});

describe('parseRange', () => {
  it.each([
    ['v0.1', { from: 'v0.1', fromMergeBase: false }],
    ['v0.1..v0.2', { from: 'v0.1', to: 'v0.2', fromMergeBase: false }],
    ['v0.1..', { from: 'v0.1', to: 'HEAD', fromMergeBase: false }],
    ['..v0.2', { from: 'HEAD', to: 'v0.2', fromMergeBase: false }],
    ['origin/main...HEAD', { from: 'origin/main', to: 'HEAD', fromMergeBase: true }],
    ['origin/main...', { from: 'origin/main', to: 'HEAD', fromMergeBase: true }],
  ])('reads %s as git diff does', (spec, range) => {
    expect(parseRange(spec)).toEqual(range);
  });
});
