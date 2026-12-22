import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { configWarnings, loadConfig, parseConfig } from '../../src/config.js';
import { PRESETS, runInit } from '../../src/init.js';
import { text } from '../../src/texts.js';
import { NotMyCallError } from '../../src/types.js';
import { createRepo } from '../git-repo.js';
import { isolateFromGit } from '../engine/repo.js';

isolateFromGit();

const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'presets');
const TEAM = readFileSync(join(FIXTURES, 'team.yml'), 'utf8');
const SENSITIVE = ['security', 'pricing', 'legal', 'privacy', 'customer-data'];

const preset = (name: string) => readFileSync(join(PRESETS, `${name}.yml`), 'utf8');

describe('the presets', () => {
  it.each(['ai-company', 'hybrid-team'])(
    '%s validates with agents, keeps the sensitive kinds for people and ends by asking to replace the names',
    (name) => {
      const config = parseConfig(preset(name));
      expect(configWarnings(config)).toEqual([]);
      expect(Object.keys(config.agents ?? {})).not.toEqual([]);
      expect(config.limits.peopleOnly).toEqual(SENSITIVE);
      expect(config.fallback.neverAssume).toEqual(SENSITIVE);
      expect(preset(name).trimEnd().split('\n').at(-1)).toMatch(/^# Replace /);
    },
  );
});

describe('init --preset', () => {
  let repo: ReturnType<typeof initRepo>;

  afterEach(() => {
    repo.remove();
  });

  function initRepo() {
    const created = createRepo();
    created.git('config', 'user.name', 'Sam');
    const root = created.git('rev-parse', '--show-toplevel').trim();
    return { ...created, root, read: (file: string) => readFileSync(join(root, file), 'utf8') };
  }

  it.each(['ai-company', 'hybrid-team'])(
    'writes the %s preset as a config that loads, and a second run changes nothing',
    async (name) => {
      repo = initRepo();
      await runInit(repo.root, { preset: name });
      expect(repo.read('NOTMYCALL.yml')).toBe(preset(name));
      expect(Object.keys((await loadConfig(repo.root)).agents ?? {})).not.toEqual([]);

      const again = await runInit(repo.root, { preset: name });
      expect(again.files.map(({ action }) => action)).toEqual(['kept', 'kept', 'kept', 'kept']);
      expect(repo.read('NOTMYCALL.yml')).toBe(preset(name));
    },
  );

  it('keeps an existing config unless told to replace it with the preset', async () => {
    repo = initRepo();
    await runInit(repo.root);
    const solo = repo.read('NOTMYCALL.yml');

    await runInit(repo.root, { preset: 'team' }, FIXTURES);
    expect(repo.read('NOTMYCALL.yml')).toBe(solo);

    const { files } = await runInit(repo.root, { preset: 'team', force: true }, FIXTURES);
    expect(files[0]).toEqual({ file: 'NOTMYCALL.yml', action: 'updated' });
    expect(repo.read('NOTMYCALL.yml')).toBe(TEAM);
  });

  it.each(['startup', '../presets/team', 'README'])(
    'refuses %s, which is not a preset, and writes nothing',
    async (name) => {
      repo = initRepo();
      const refused = runInit(repo.root, { preset: name }, FIXTURES);
      await expect(refused).rejects.toThrow(NotMyCallError);
      await expect(refused).rejects.toThrow(text('init.preset_unknown', { presets: 'team', value: name }));
      expect(repo.git('status', '--porcelain', '--untracked-files=all')).toBe('');
    },
  );
});
