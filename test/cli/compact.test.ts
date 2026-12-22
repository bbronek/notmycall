import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { renderDecision } from '../../src/decisions.js';
import { text } from '../../src/texts.js';
import type { Decision } from '../../src/types.js';
import { decision } from '../history/decision.js';
import { buildPackage, cliRepo } from './binary.js';

const readmeClock = join(import.meta.dirname, '..', 'readme', 'clock.ts');
const clock = { NODE_OPTIONS: `--import=${pathToFileURL(readmeClock).href}` };

const cacheTtl = decision('2026-05-04-cache-ttl', { priority: 'fyi', decision: 'One hour.' });
const searchEngine = decision('2026-06-01-search-engine', {
  status: 'superseded',
  decision: 'Postgres full-text search.',
  supersededBy: '2026-11-02-search-engine',
});
const searchEngineAgain = decision('2026-11-02-search-engine', {
  decision: 'A search service.',
  supersedes: '2026-06-01-search-engine',
});
const couponLimit = decision('2026-12-20-coupon-limit', { priority: 'fyi', decision: 'One per order.' });
const retryPolicy = decision('2026-04-01-retry-policy', {
  status: 'assumed',
  priority: 'fyi',
  decidedBy: 'agent',
  via: 'agent',
  awaiting: 'priya',
});

const file = ({ id }: Decision) => `decisions/${id.slice(0, 4)}/${id.slice(5, 7)}/${id}.md`;

describe('notmycall compact', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args, clock);

  function seeded() {
    repo = cliRepo();
    for (const seed of [cacheTtl, searchEngine, searchEngineAgain, couponLimit, retryPolicy]) {
      repo.write(file(seed), renderDecision(seed));
    }
  }

  it('rolls old decisions into the archive and lists them in the log', () => {
    seeded();
    const ids = (run: { stdout: string }) => JSON.parse(run.stdout).decisions.map(({ id }: Decision) => id).sort();
    const before = ids(notmycall('log', '--json'));

    expect(notmycall('compact')).toEqual({
      status: 0,
      stdout: [
        `Archived ${cacheTtl.id} in decisions/archive/2026.md`,
        `Archived ${searchEngine.id} in decisions/archive/2026.md`,
        '',
        text('cli.compact_commit'),
        '',
      ].join('\n'),
      stderr: '',
    });
    expect(existsSync(join(repo.root, file(cacheTtl)))).toBe(false);
    expect(existsSync(join(repo.root, 'decisions', '2026', '05'))).toBe(false);
    expect(existsSync(join(repo.root, file(searchEngine)))).toBe(false);
    for (const kept of [searchEngineAgain, couponLimit, retryPolicy]) {
      expect(existsSync(join(repo.root, file(kept)))).toBe(true);
    }
    expect(ids(notmycall('log', '--json'))).toEqual(before);
    expect(notmycall('log', cacheTtl.id).stdout).toContain(`${cacheTtl.id}   decided by priya on 2026-05-04\n`);

    expect(notmycall('compact')).toEqual({
      status: 0,
      stdout: `${text('cli.compact_none', { days: 90 })}\n`,
      stderr: '',
    });
    expect(JSON.parse(notmycall('compact', '--json').stdout)).toEqual({ status: 'none', decisions: [] });
  });
});
