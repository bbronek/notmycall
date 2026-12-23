import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { text } from '../../src/texts.js';
import { trust, trustEntries } from '../../src/trust.js';
import type { AskRequest } from '../../src/types.js';
import { engineRepo, fakeClock, isolateFromGit } from './repo.js';

isolateFromGit();

const ASKED = '2027-03-02T10:13:41Z';
const TEAM = 'people:\n  alex: { role: tech-lead }\ndefault: alex\n';
const SOURCES = 'sources:\n  adrs: [docs/adr/*.md]\n  specs: [specs/*.md]\n';
const POSTGRES =
  '# 3. Use Postgres for all data\n\nDate: 2026-01-19\n\n## Status\n\nAccepted\n\n## Decision\n\n' +
  'We keep all application data in one Postgres database, also the search index.\n';
const RETURNS = '# Returns\n\n## Window\n\nA customer can return an order within thirty days of delivery.\n';

const database: AskRequest = {
  question: 'Should the search index live in Postgres or in another database?',
  options: ['Postgres', 'Elasticsearch'],
  recommendation: 0,
};
const adr = {
  source: 'adr',
  state: 'accepted',
  file: 'docs/adr/0003-use-postgres.md',
  title: 'Use Postgres for all data',
  heading: 'Decision',
  line: 9,
  date: '2026-01-19',
  excerpt: 'We keep all application data in one Postgres database, also the search index.',
};

describe('Engine, in a repo that names its specs and ADRs', () => {
  let repo: ReturnType<typeof engineRepo>;

  beforeEach(() => {
    repo = engineRepo(TEAM + SOURCES);
    repo.write('docs/adr/0003-use-postgres.md', POSTGRES);
    repo.write('specs/returns.md', RETURNS);
  });

  afterEach(() => repo.remove());

  const engine = () => repo.engine(fakeClock(ASKED));

  it('returns the ADR that settles a question instead of asking it, until it is confirmed as new', async () => {
    const stopped = await engine().ask(database);

    expect(stopped).toMatchObject({ status: 'review_existing', related: [], next: text('next.review_existing_sources') });
    expect(stopped).toHaveProperty('sources', [expect.objectContaining(adr)]);
    expect(await engine().check()).toMatchObject({ tickets: [] });
    expect(await engine().ask({ ...database, confirmNew: true })).toMatchObject({ status: 'assumed' });
  });

  it('returns decisions and documents side by side in a search, with the day git last changed a spec', async () => {
    repo.commit('Add the specs');
    const day = repo.git('log', '-1', '--format=%as').trim();
    await engine().record({ question: 'How long can a customer return a gift?', decision: 'Sixty days.', confirmNew: true });

    const result = await engine().find({ topic: 'customer return days' });

    expect(result).toMatchObject({
      status: 'found',
      decisions: [{ decision: 'Sixty days.' }],
      sources: [{ source: 'spec', state: 'current', file: 'specs/returns.md', line: 5, date: day }],
      next: text('next.found_sources'),
    });
  });

  it('stops a decision from chat that a document may already settle', async () => {
    const chat = { question: database.question, decision: 'Elasticsearch.' };

    expect(await engine().record(chat)).toMatchObject({
      status: 'review_existing',
      sources: [adr],
      next: text('next.review_existing_record_sources'),
    });
    expect(await engine().record({ ...chat, confirmNew: true })).toMatchObject({ status: 'recorded' });
  });

  it('says that nothing is recorded when neither decisions nor documents match, and searches only decisions among ids', async () => {
    expect(await engine().find({ topic: 'webhook retries' })).toMatchObject({
      status: 'none',
      decisions: [],
      sources: [],
      next: text('next.none'),
    });
    expect(await engine().find({ topic: 'Postgres database', among: new Set() })).not.toHaveProperty('sources');
  });

  it('behaves as before when the config names no sources', async () => {
    repo.write('NOTMYCALL.yml', TEAM);

    const result = await engine().find({ topic: 'Postgres database' });

    expect(result).toMatchObject({ status: 'none', decisions: [] });
    expect(result).not.toHaveProperty('sources');
    expect(await engine().ask(database)).toMatchObject({ status: 'assumed' });
  });

  it('sends an agent decider what the documents say, but no passage that holds a secret', async () => {
    const heard = join(repo.root, '.heard.json');
    const decide = join(import.meta.dirname, '..', 'fixtures', 'adapters', 'decide.mjs');
    const run = [process.execPath, decide, heard, JSON.stringify({ option: 1, confidence: 0.9, reason: 'ADR 3.' })];
    const agents = `agents:\n  cto: { owner: alex, roles: [tech-lead], run: ${JSON.stringify(run)} }\n`;
    repo.write('NOTMYCALL.yml', `${TEAM}${agents}roles:\n  tech-lead: [architecture]\n${SOURCES}`);
    const secret = `ghp_${'a1B2'.repeat(9)}`;
    repo.write('specs/search.md', `# Search index\n\nThe search index database token is ${secret}.\n`);
    await trust(await trustEntries(await loadConfig(repo.root), repo.root), repo.root);

    await engine().ask({ ...database, kind: 'architecture', confirmNew: true });
    const { sources } = JSON.parse(readFileSync(heard, 'utf8')).request;

    expect(sources).toEqual([expect.objectContaining(adr)]);
  });
});
