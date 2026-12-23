import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { renderDecision } from '../../src/decisions.js';
import { text } from '../../src/texts.js';
import { decision } from '../history/decision.js';
import { buildPackage, cliRepo } from './binary.js';

const readmeClock = join(import.meta.dirname, '..', 'readme', 'clock.ts');
const clock = { NODE_OPTIONS: `--import=${pathToFileURL(readmeClock).href}` };
const fixture = (...path: string[]) => readFileSync(join(import.meta.dirname, '..', 'fixtures', ...path), 'utf8');

const searchEngine = [
  '---',
  'question: Which search engine do we use?',
  'decision: Postgres full-text search until we pass a million rows.',
  'decided_by: alex',
  'decided_at: 2027-02-01T09:00:00Z',
  '---',
  '',
].join('\n');

const searchRanking = decision('2027-03-01-search-ranking', {
  status: 'assumed',
  question: 'Do we rank results by date?',
  decision: 'Newest first.',
  decidedBy: 'agent',
  via: 'agent',
  awaiting: 'sam',
  paths: ['app/search/rank.rb'],
});

describe('notmycall log', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args);

  it('lists every decision on one line, newest first, and searches them', () => {
    repo = cliRepo(fixture('config', 'example.yml'));
    expect(notmycall('log').stdout).toBe(`${text('cli.log_empty')}\n`);
    repo.write('decisions/2027-01-12-guest-checkout.md', fixture('decisions', '2027-01-12-guest-checkout.md'));
    repo.write('decisions/search-engine.md', searchEngine);

    const searchBlock =
      'search-engine   decided by alex on 2027-02-01\n' +
      'Q: Which search engine do we use?\n' +
      'A: Postgres full-text search until we pass a million rows.\n';
    expect(notmycall('log')).toEqual({
      status: 0,
      stdout:
        'search-engine               alex    Postgres full-text search until we pass a million rows.\n' +
        '2027-01-12-guest-checkout   priya   No, account required.\n',
      stderr: '',
    });
    expect(notmycall('log', 'search', 'engine').stdout).toBe(searchBlock);
    expect(notmycall('log', 'payroll export').stdout).toBe(`${text('cli.log_none', { query: 'payroll export' })}\n`);

    expect(JSON.parse(notmycall('log', '--json').stdout)).toMatchObject({
      status: 'found',
      decisions: [
        { id: 'search-engine', state: 'decided', decided_by: 'alex', file: 'decisions/search-engine.md' },
        { id: '2027-01-12-guest-checkout', state: 'decided', decided_at: '2027-01-12T10:24:10Z' },
      ],
      next: text('next.found'),
      open_follow_ups: [{ id: '2027-01-12-guest-checkout' }],
    });
  });

  it('filters the log by date, person, area and status', () => {
    repo = cliRepo(fixture('config', 'example.yml'));
    repo.write('decisions/2027/2027-01-12-guest-checkout.md', fixture('decisions', '2027-01-12-guest-checkout.md'));
    repo.write('decisions/search-engine.md', searchEngine);
    repo.write('decisions/2027/2027-03-01-search-ranking.md', renderDecision(searchRanking));
    const ids = (...args: string[]) =>
      (JSON.parse(notmycall('log', '--json', ...args).stdout) as { decisions: { id: string }[] }).decisions.map(
        ({ id }) => id,
      );

    expect(ids('--since', '2027-02-01')).toEqual(['2027-03-01-search-ranking', 'search-engine']);
    expect(ids('--until', '2027-01-31')).toEqual(['2027-01-12-guest-checkout']);
    expect(ids('--by', 'product')).toEqual(['2027-03-01-search-ranking', '2027-01-12-guest-checkout']);
    expect(ids('--by', 'alex', '--since', '2027-01-13')).toEqual(['search-engine']);
    expect(ids('--area', 'search')).toEqual(['2027-03-01-search-ranking']);
    expect(ids('--status', 'overturned')).toEqual(['2027-01-12-guest-checkout']);
    expect(ids('guests', 'search')).toHaveLength(2);
    expect(ids('guests', 'search', '--since', '2027-02-01')).toEqual(['search-engine']);

    expect(notmycall('log', '--status', 'assumed')).toEqual({
      status: 0,
      stdout: '2027-03-01-search-ranking   assumed   Newest first.\n',
      stderr: '',
    });
    expect(notmycall('log', '--by', 'nobody').stdout).toBe(`${text('cli.log_none_filtered')}\n`);
    expect(JSON.parse(notmycall('log', 'payroll', '--area', 'checkout', '--json').stdout)).toMatchObject({
      status: 'none',
      decisions: [],
      next: text('next.none'),
    });
  });

  it('searches every decision the filters keep, however many others match the words better', () => {
    repo = cliRepo(fixture('config', 'example.yml'));
    const carts = Array.from({ length: 6 }, (_, n) =>
      decision(`2027-02-0${n + 1}-cart-limit`, { question: 'How many items fit in a checkout cart?', decidedBy: 'sam' }),
    );
    const refunds = decision('2027-01-05-checkout-refunds', { question: 'Do we refund at checkout?' });
    const replaced = decision('2027-01-04-checkout-refunds', {
      question: 'Do we refund at checkout?',
      status: 'superseded',
      supersededBy: refunds.id,
      decidedBy: 'alex',
    });
    for (const written of [...carts, refunds, replaced]) {
      repo.write(`decisions/${written.id}.md`, renderDecision(written));
    }
    const ids = (...args: string[]) =>
      (JSON.parse(notmycall('log', '--json', ...args).stdout) as { decisions: { id: string }[] }).decisions.map(
        ({ id }) => id,
      );

    expect(ids('checkout', 'cart')).toHaveLength(5);
    expect(ids('checkout', 'cart', '--by', 'priya')).toEqual([refunds.id]);
    expect(ids('checkout', 'cart', '--status', 'superseded')).toEqual([replaced.id]);
  });

  it('tells the story of one decision from its file, the event log of this clone and git', () => {
    repo = cliRepo(fixture('config', 'example.yml'));
    const id = '2027-01-12-guest-checkout';
    repo.write('app/checkout/cart.rb', 'class Cart\nend\n');
    repo.write(`decisions/2027/${id}.md`, fixture('decisions', `${id}.md`));
    repo.commit(`docs(decisions): record ${id}`);
    repo.write('app/checkout/cart.rb', 'class Cart\n  ACCOUNT = true\nend\n');
    repo.commit('Require an account in the cart');
    const events = [
      { at: '2027-01-12T10:09:41Z', event: 'ask', id, priority: 'can-wait', asked_by: 'claude-code' },
      { at: '2027-01-12T10:09:42Z', event: 'delivered', id },
      { at: '2027-01-20T08:00:00Z', event: 'find', id, asked_by: 'codex' },
      { at: '2027-01-21T08:00:00Z', event: 'guard_hit', id, asked_by: 'codex' },
    ];
    repo.write('.git/notmycall/events.jsonl', events.map((event) => `${JSON.stringify(event)}\n`).join(''));
    const account = 'No, account required.';
    const commit = (rev: string) => {
      const [sha = '', time = '', subject = ''] = repo.git('log', '-1', '--format=%H%n%at%n%s', rev).trim().split('\n');
      return `  ${sha.slice(0, 7)}  ${new Date(Number(time) * 1000).toISOString().slice(0, 10)}  Test  ${subject}`;
    };

    expect(notmycall('log', id)).toEqual({
      status: 0,
      stdout: [
        `${id}   decided by priya on 2027-01-12`,
        'Q: Should guests be able to check out without an account?',
        'A: No, account required.',
        'Note: B2B only, we need the VAT ID.',
        '',
        `  2027-01-12 10:09  ${text('cli.story_asked', { by: 'claude-code' })} (can-wait)`,
        `  2027-01-12 10:09  ${text('cli.story_assumed')}: Yes, email only`,
        `  2027-01-12 10:24  ${text('cli.story_decided', { person: 'priya', via: 'slack-reaction', answer: account })}`,
        `  2027-01-12 10:24  ${text('cli.story_overturned')}`,
        '',
        text('cli.story_commits_wrote'),
        commit('HEAD~1'),
        '',
        text('cli.story_commits_built'),
        commit('HEAD'),
        '',
        text('cli.story_found', { n: 2 }),
        '',
      ].join('\n'),
      stderr: '',
    });
    expect(JSON.parse(notmycall('log', id, '--json').stdout)).toMatchObject({
      status: 'history',
      id,
      state: 'decided',
      decided_by: 'priya',
      file: `decisions/2027/${id}.md`,
      facts: [
        { fact: 'asked', at: '2027-01-12T10:09:41Z', by: 'claude-code', priority: 'can-wait' },
        { fact: 'assumed', answer: 'Yes, email only' },
        { fact: 'delivered', at: '2027-01-12T10:09:42Z' },
        { fact: 'decided', by: 'priya', via: 'slack-reaction' },
        { fact: 'overturned', by: 'priya' },
      ],
      commits: {
        wrote: [{ subject: `docs(decisions): record ${id}`, author: 'Test' }],
        built_on: [{ subject: 'Require an account in the cart' }],
      },
      found: 2,
      logged: true,
    });
  });

  it('shows the chain of decisions that replaced one another in the story of each, newest first', () => {
    repo = cliRepo(fixture('config', 'example.yml'));
    const postgres = decision('2027-01-05-search-engine', { decidedBy: 'priya', question: 'Which search engine?' });
    const elastic = decision('2027-02-01-search-engine', { decidedBy: 'sam', supersedes: postgres.id });
    repo.write(`decisions/2027/01/${postgres.id}.md`, renderDecision(postgres));
    repo.commit('Search with Postgres');
    const replaced = { ...postgres, status: 'superseded', supersededBy: elastic.id } as const;
    repo.write(`decisions/2027/01/${postgres.id}.md`, renderDecision(replaced));
    repo.write(`decisions/2027/02/${elastic.id}.md`, renderDecision(elastic));
    const sha = repo.git('rev-parse', '--short=7', 'HEAD').trim();
    const day = new Date(Number(repo.git('log', '-1', '--format=%at').trim()) * 1000).toISOString().slice(0, 10);

    const story = notmycall('log', postgres.id).stdout.split('\n');
    const chain = story.indexOf(text('cli.chain'));
    expect(story.slice(chain, chain + 3)).toEqual([
      text('cli.chain'),
      `  ${elastic.id}   decided by sam on 2027-02-01   ${text('cli.chain_uncommitted')}`,
      `  ${postgres.id}   superseded                     ${sha}  ${day}   ${text('cli.chain_this')}`,
    ]);
    expect(JSON.parse(notmycall('log', elastic.id, '--json').stdout).chain).toEqual([
      expect.objectContaining({ id: elastic.id, state: 'decided' }),
      expect.objectContaining({ id: postgres.id, superseded_by: elastic.id, commit: expect.anything() }),
    ]);
    expect(notmycall('log', 'search-engine').stdout).not.toContain(text('cli.chain'));
  });

  it('lists the decisions a branch added and changed since its base, and who they still wait for', () => {
    repo = cliRepo(fixture('config', 'example.yml'));
    repo.write('decisions/search-engine.md', searchEngine);
    repo.commit('Start');
    repo.git('branch', '--move', 'main');
    repo.git('checkout', '--quiet', '-b', 'ranking');
    repo.write('decisions/2027/2027-03-01-search-ranking.md', renderDecision(searchRanking));
    repo.write('decisions/search-engine.md', searchEngine.replace('Postgres full-text search', 'Elasticsearch'));
    repo.write('decisions/archive/2027.md', fixture('decisions', 'archive', '2027.md'));
    repo.commit('Rank search results');

    expect(notmycall('log', '--base', 'main')).toEqual({
      status: 0,
      stdout: [
        text('cli.log_base_added', { base: 'main' }),
        '',
        `2027-03-01-search-ranking   assumed on 2027-03-01   ${text('cli.found_waiting', { person: 'sam' })}`,
        'Q: Do we rank results by date?',
        'A: Newest first.',
        '',
        text('cli.log_base_changed', { base: 'main' }),
        '',
        'search-engine   decided by alex on 2027-02-01',
        'Q: Which search engine do we use?',
        'A: Elasticsearch until we pass a million rows.',
        '',
        text('cli.log_base_archived', { base: 'main', files: 'decisions/archive/2027.md' }),
        '',
      ].join('\n'),
      stderr: '',
    });
    expect(JSON.parse(notmycall('log', '--base', 'main', '--json').stdout)).toMatchObject({
      status: 'found',
      base: 'main',
      start: repo.git('rev-parse', 'main').trim(),
      decisions: [
        { id: '2027-03-01-search-ranking', state: 'assumed', change: 'added', awaiting: 'sam' },
        { id: 'search-engine', state: 'decided', change: 'changed', decided_by: 'alex' },
      ],
      archives: ['decisions/archive/2027.md'],
      next: text('next.found'),
    });
    expect(notmycall('log', '--base', 'ranking').stdout).toBe(`${text('cli.log_base_none', { base: 'ranking' })}\n`);
    expect(notmycall('log', '--base', 'nowhere')).toEqual({
      status: 1,
      stdout: '',
      stderr: `${text('history.base_unknown', { base: 'nowhere' })}\n`,
    });
  });

  it('sums up who decided, what was overturned and who has questions waiting longest', () => {
    repo = cliRepo(fixture('config', 'example.yml'));
    repo.write('decisions/2027/2027-01-12-guest-checkout.md', fixture('decisions', '2027-01-12-guest-checkout.md'));
    repo.write('decisions/search-engine.md', searchEngine);
    const ranking = { ...searchRanking, askedAt: '2026-11-24T09:09:41Z' };
    repo.write('decisions/2027/2027-03-01-search-ranking.md', renderDecision(ranking));
    const payroll = {
      id: '2026-11-22-payroll-export',
      question: 'Which format does the payroll export use?',
      priority: 'blocking',
      decider: 'alex',
      because: 'alex decides what nothing else claims',
      askedAt: '2026-11-22T08:00:00Z',
    };
    repo.write(`.git/notmycall/tickets/${payroll.id}.json`, JSON.stringify(payroll));

    expect(binary.run(repo.root, ['log', '--summary'], clock)).toEqual({
      status: 0,
      stdout: [
        `${text('cli.summary_people')}               2`,
        `${text('cli.summary_agents')}               1`,
        `${text('cli.summary_answered')}   1`,
        `${text('cli.summary_overturned')}          1`,
        `${text('cli.summary_waiting')}               2`,
        '',
        text('cli.summary_oldest'),
        `  ${payroll.id}   blocking   ${text('cli.summary_waits', { person: 'alex', age: '2 d ago' })}`,
        `  2027-03-01-search-ranking   ${text('cli.summary_waits', { person: 'sam', age: '1 h ago' })}`,
        '',
        text('cli.summary_by_person'),
        '  alex   1',
        '  sam    1',
        '',
      ].join('\n'),
      stderr: '',
    });
    expect(JSON.parse(notmycall('log', '--summary', '--json').stdout)).toEqual({
      status: 'summary',
      decided_by_people: 2,
      decided_by_agents: 1,
      assumptions_answered: 1,
      overturned: 1,
      waiting: 2,
      oldest_waiting: [
        {
          id: payroll.id,
          question: payroll.question,
          awaiting: 'alex',
          asked_at: payroll.askedAt,
          priority: 'blocking',
        },
        { id: ranking.id, question: ranking.question, awaiting: 'sam', asked_at: ranking.askedAt },
      ],
      waiting_by: [
        { person: 'alex', count: 1 },
        { person: 'sam', count: 1 },
      ],
    });
  });
});
