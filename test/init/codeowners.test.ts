import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { runInit } from '../../src/init.js';
import { resolveRoute } from '../../src/routing.js';
import { text } from '../../src/texts.js';
import { NotMyCallError } from '../../src/types.js';
import { createRepo } from '../git-repo.js';
import { isolateFromGit } from '../engine/repo.js';

isolateFromGit();

const fixtures = join(import.meta.dirname, '..', 'fixtures', 'codeowners');
const fixture = readFileSync(join(fixtures, 'CODEOWNERS'), 'utf8');
const expectedOwners: Record<string, string[]> = JSON.parse(readFileSync(join(fixtures, 'owners.json'), 'utf8'));

const KEYS: Record<string, string> = {
  '@acme/docs-team': 'acme-docs-team',
  '@sam': 'sam',
  '@priya': 'priya',
  '@oskar': 'oskar',
  '@jordan': 'jordan',
  'data@example.com': 'data',
};

describe('init --from CODEOWNERS', () => {
  let repo: ReturnType<typeof initRepo>;

  afterEach(() => {
    repo.remove();
  });

  function initRepo() {
    const created = createRepo();
    created.git('config', 'user.name', 'Alex Kim');
    const root = created.git('rev-parse', '--show-toplevel').trim();
    return { ...created, root, read: (file: string) => readFileSync(join(root, file), 'utf8') };
  }

  it('starts a team file from twelve CODEOWNERS rules that routes ten paths to the owners GitHub picks', async () => {
    repo = initRepo();
    repo.write('.github/CODEOWNERS', fixture);

    const { files, codeowners } = await runInit(repo.root, { from: 'CODEOWNERS' });

    expect(files[0]).toEqual({ file: 'NOTMYCALL.yml', action: 'created' });
    expect(codeowners?.file).toBe('.github/CODEOWNERS');
    const config = await loadConfig(repo.root);
    expect(config.areas).toHaveLength(12);
    expect(Object.keys(expectedOwners)).toHaveLength(10);
    for (const [path, owners] of Object.entries(expectedOwners)) {
      const decider = resolveRoute(config, { paths: [path] }).decider.key;
      expect([path, decider]).toEqual([path, KEYS[owners[0] ?? '@priya']]);
    }
  });

  it('reads CODEOWNERS from .github/ first, then the root, then docs/, as GitHub does', async () => {
    repo = initRepo();
    repo.write('docs/CODEOWNERS', '* @oskar\n');
    expect((await runInit(repo.root, { from: 'CODEOWNERS' })).codeowners?.file).toBe('docs/CODEOWNERS');

    repo.write('CODEOWNERS', '* @priya\n');
    expect((await runInit(repo.root, { from: 'CODEOWNERS', force: true })).codeowners?.file).toBe('CODEOWNERS');

    repo.write('.github/CODEOWNERS', '* @sam\n');
    await runInit(repo.root, { from: 'CODEOWNERS', force: true });
    expect((await loadConfig(repo.root)).default).toBe('sam');
  });

  it('suggests CODEOWNERS lines that guard the config and the decisions, and never writes them', async () => {
    repo = initRepo();
    repo.write('.github/CODEOWNERS', fixture);

    expect((await runInit(repo.root, { from: 'CODEOWNERS' })).codeowners?.guard).toEqual([
      '/NOTMYCALL.yml  @priya @jordan',
      '/decisions/     @priya @jordan',
    ]);
    expect(repo.read('.github/CODEOWNERS')).toBe(fixture);

    repo.write('.github/CODEOWNERS', `${fixture}/decisions/ @sam\n`);
    expect((await runInit(repo.root)).codeowners?.guard).toEqual(['/NOTMYCALL.yml  @priya @jordan']);

    repo.write('.github/CODEOWNERS', `${fixture}/decisions/** @sam\nNOTMYCALL.yml @sam\n`);
    expect((await runInit(repo.root)).codeowners?.guard).toEqual([]);
  });

  it('refuses to start from CODEOWNERS when the repo has none, and writes nothing', async () => {
    repo = initRepo();

    const refusal = runInit(repo.root, { from: 'CODEOWNERS' });

    await expect(refusal).rejects.toThrow(NotMyCallError);
    await expect(refusal).rejects.toThrow(text('init.codeowners_missing'));
    expect(() => repo.read('NOTMYCALL.yml')).toThrow();
  });
});
