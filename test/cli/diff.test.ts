import { afterEach, describe, expect, it } from 'vitest';
import { renderDecision } from '../../src/decisions.js';
import { text } from '../../src/texts.js';
import type { Decision } from '../../src/types.js';
import { decision as made } from '../history/decision.js';
import { buildPackage, cliRepo } from './binary.js';

const decision = (id: string, fields: Partial<Decision> = {}) => made(id, { decidedBy: 'priya', ...fields });

const searchEngine = decision('2027-01-05-search-engine', { question: 'Which search engine?', decidedBy: 'sam' });
const guestCheckout = decision('2027-01-12-guest-checkout', {
  status: 'assumed',
  question: 'Can guests check out?',
  options: ['Yes, email only', 'No, account required'],
  assumed: 0,
  decision: 'Yes, email only',
  decidedBy: 'agent',
  via: 'agent',
  awaiting: 'priya',
});
const ranking = decision('2027-02-01-ranking', {
  question: 'How do we rank results?',
  decision: 'By sales.',
  decidedBy: 'alex',
  supersedes: searchEngine.id,
});

describe('notmycall diff', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  function releases() {
    repo = cliRepo();
    const record = (file: string, written: Decision) => repo.write(`decisions/${file}`, renderDecision(written));
    record(`${searchEngine.id}.md`, searchEngine);
    record(`${guestCheckout.id}.md`, guestCheckout);
    repo.commit('Release 0.1');
    repo.git('tag', 'v0.1');
    record(`${searchEngine.id}.md`, { ...searchEngine, status: 'superseded', supersededBy: ranking.id });
    record(`${guestCheckout.id}.md`, {
      ...guestCheckout,
      status: 'decided',
      chosen: 1,
      overturned: true,
      decision: 'No, account required',
      decidedBy: 'priya',
      via: 'inbox',
    });
    record(`2027/02/${ranking.id}.md`, ranking);
    repo.commit('Release 0.2');
    repo.git('tag', 'v0.2');
  }

  it('reads the history of decisions kept in the root of the repo', () => {
    repo = cliRepo('people:\n  alex: {}\ndefault: alex\ndecisions_dir: .\n');
    repo.commit('Start');
    repo.git('tag', 'start');
    repo.write(`2027/02/${ranking.id}.md`, renderDecision(ranking));
    repo.commit('Record the ranking');

    for (const args of [
      ['diff', 'start..HEAD'],
      ['ci', '--base', 'start'],
      ['log', ranking.id],
      ['show', `${ranking.id}@HEAD`],
      ['why', '2027'],
    ]) {
      const { status, stdout, stderr } = binary.run(repo.root, args);
      expect({ args, status, stderr }).toEqual({ args, status: 0, stderr: '' });
      expect(stdout).toContain(ranking.id);
    }
    expect(binary.run(repo.root, ['log', ranking.id]).stdout).toContain('Record the ranking');
    expect(binary.run(repo.root, ['why', '2027']).stdout).toContain(`(${ranking.id})`);
  });

  it('lists the decisions two refs differ on, grouped by what happened to them', () => {
    releases();
    expect(binary.run(repo.root, ['diff', 'v0.1..v0.2'])).toEqual({
      status: 0,
      stdout: [
        text('cli.diff_stat', { range: 'v0.1..v0.2', stat: '1 added, 1 overturned, 1 superseded' }),
        '',
        text('cli.diff_added'),
        '',
        '2027-02-01-ranking   decided by alex on 2027-02-01',
        'Q: How do we rank results?',
        'A: By sales.',
        '',
        text('cli.diff_overturned'),
        '',
        '2027-01-12-guest-checkout   decided by priya on 2027-01-12',
        'Q: Can guests check out?',
        'A: No, account required',
        '',
        text('cli.diff_superseded'),
        '',
        `2027-01-05-search-engine   superseded   ${text('cli.diff_replaced_by', { id: ranking.id })}`,
        'Q: Which search engine?',
        'A: Yes.',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  it('keeps only the decisions on a branch that still wait on a person with --waiting', () => {
    releases();
    repo.git('checkout', '--quiet', '-b', 'pricing');
    const pricing = decision('2027-02-03-pricing', {
      status: 'assumed',
      question: 'Do we show prices with tax?',
      decision: 'With tax.',
      decidedBy: 'agent',
      via: 'agent',
      awaiting: 'jordan',
    });
    repo.write(`decisions/2027/02/${pricing.id}.md`, renderDecision(pricing));
    repo.write(`decisions/2027/02/${ranking.id}.md`, renderDecision({ ...ranking, decision: 'By margin.' }));
    repo.commit('Show prices with tax');
    expect(binary.run(repo.root, ['diff', 'v0.2...', '--waiting']).stdout).toBe(
      [
        text('cli.diff_stat', { range: 'v0.2...', stat: '1 added' }),
        '',
        text('cli.diff_added'),
        '',
        `2027-02-03-pricing   assumed on 2027-02-03   ${text('cli.found_waiting', { person: 'jordan' })}`,
        'Q: Do we show prices with tax?',
        'A: With tax.',
        '',
      ].join('\n'),
    );
    const answered = { ...pricing, status: 'decided', decidedBy: 'jordan' } as const;
    repo.write(`decisions/2027/02/${pricing.id}.md`, renderDecision(answered));
    repo.commit('Answer the pricing question');
    expect(binary.run(repo.root, ['diff', 'v0.2...', '--waiting']).stdout).toBe(
      `${text('cli.diff_none_waiting', { range: 'v0.2...' })}\n`,
    );
  });

  it('prints the changes as JSON', () => {
    releases();
    const { status, stdout } = binary.run(repo.root, ['diff', 'v0.1..v0.2', '--json']);
    expect(status).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      status: 'found',
      from: 'v0.1',
      to: 'v0.2',
      from_commit: repo.git('rev-parse', 'v0.1').trim(),
      to_commit: repo.git('rev-parse', 'v0.2').trim(),
      decisions: [
        expect.objectContaining({ id: ranking.id, change: 'added', state: 'decided', decided_by: 'alex' }),
        expect.objectContaining({ id: guestCheckout.id, change: 'overturned', decided_by: 'priya' }),
        expect.objectContaining({ id: searchEngine.id, change: 'superseded', superseded_by: ranking.id }),
      ],
      moved: [],
      next: text('next.found'),
    });
  });
});
