import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeClock, isolateFromGit } from '../engine/repo.js';
import { buildPackage, cliRepo } from './binary.js';

isolateFromGit();

const example = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'example.yml'), 'utf8');

describe('the notmycall package', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  it('exports the engine and the helpers behind the commands', async () => {
    repo = cliRepo(example);
    const entry = (await import(pathToFileURL(binary.entry).href)) as typeof import('../../src/index.js');
    const clock = fakeClock('2027-01-12T10:09:41Z');

    const config = await entry.loadConfig(repo.root);
    const route = entry.resolveRoute(config, { kind: 'scope', paths: ['app/search/query.rb'] });
    expect(route.because).toBe('product decides scope, and sam owns search');
    expect(() => entry.parseConfig('people: {}\n')).toThrow(entry.NotMyCallError);

    const engine = new entry.Engine({ cwd: repo.root, now: clock.now, sleep: clock.sleep });
    const ship = await engine.ask({
      question: 'Ship on Friday?',
      options: ['Yes', 'No'],
      recommendation: 1,
      priority: 'fyi',
    });
    expect(ship).toMatchObject({ status: 'assumed', decision: { decision: 'No' } });
    expect(new entry.DecisionLog(repo.root, await entry.stateDir(repo.root)).list()).toHaveLength(1);
  });
});
