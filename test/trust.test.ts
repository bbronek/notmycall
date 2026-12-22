import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseConfig } from '../src/config.js';
import { isTrusted, trust, trustEntries, trustFile, trustStatus } from '../src/trust.js';
import type { Config } from '../src/types.js';
import { removeFolder } from './remove-folder.js';

const aiCompany = readFileSync(join(import.meta.dirname, 'fixtures', 'config', 'ai-company.yml'), 'utf8');
const config = parseConfig(aiCompany);

function edited(from: string, to: string) {
  expect(aiCompany).toContain(from);
  return parseConfig(aiCompany.replace(from, to));
}

describe('trust', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'notmycall-trust-'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    removeFolder(dir);
    rmSync(trustFile(), { force: true });
  });

  async function approve(given: Config, root = dir) {
    await trust(await trustEntries(given, root), root);
  }

  it('trusts no command until a person runs trust', async () => {
    expect(await isTrusted(config, dir)).toBe(false);
    expect(await isTrusted(config, dir, 'release')).toBe(false);
    expect(await isTrusted(config, dir, 'support')).toBe(false);

    await approve(config);

    expect(await isTrusted(config, dir)).toBe(true);
    expect(await isTrusted(config, dir, 'release')).toBe(true);
    expect(await isTrusted(config, dir, 'support')).toBe(true);
  });

  it('stops trusting a run entry whose argv changed, and keeps trusting the others', async () => {
    await approve(config);

    const changed = edited('"tools/release-agent.mjs"]', '"tools/release-agent.mjs", "--yes"]');

    expect(await isTrusted(changed, dir)).toBe(false);
    expect(await isTrusted(changed, dir, 'release')).toBe(false);
    expect(await isTrusted(changed, dir, 'support')).toBe(true);
    expect((await trustStatus(changed, dir)).map(({ name, state }) => [name, state])).toEqual([
      ['agents.release.run', 'changed'],
      ['agents.support.run', 'trusted'],
    ]);
  });

  it('asks again when the same command moves to another agent', async () => {
    const answeringAs = (agent: string) =>
      parseConfig(
        'people:\n  alex: { role: tech-lead }\nroles:\n  tech-lead: [architecture]\ndefault: alex\n' +
          `agents:\n  ${agent}: { owner: alex, roles: [tech-lead], run: [node, cto.mjs] }\n`,
      );
    await approve(answeringAs('cto'));

    const moved = answeringAs('pm');

    expect(await trustStatus(moved, dir)).toMatchObject([
      { name: 'agents.pm.run', agent: 'pm', run: ['node', 'cto.mjs'], state: 'new' },
    ]);
  });

  it('drops the approvals of entries the file no longer has when a person trusts again', async () => {
    await approve(config);
    await approve(edited('"tools/release-agent.mjs"]', '"tools/release-agent.mjs", "--yes"]'));

    expect(await isTrusted(config, dir, 'release')).toBe(false);
    expect(await isTrusted(config, dir, 'support')).toBe(true);
  });

  it.each([
    ['as an argument', ['node', 'tools/decide.mjs']],
    ['with ./ and a flag', ['node', '--import=./tools/decide.mjs', '-']],
    ['inside a shell command', ['sh', '-c', 'node "tools/decide.mjs" --json']],
  ])('asks again when a repo file that the command names %s changes', async (_, run) => {
    const naming = parseConfig(aiCompany.replace('["node", "tools/release-agent.mjs"]', JSON.stringify(run)));
    const state = async () => (await trustStatus(naming, dir))[0];
    const script = join(dir, 'tools', 'decide.mjs');
    mkdirSync(join(dir, 'tools'));
    writeFileSync(script, 'process.stdout.write("{}");\n');
    await approve(naming);
    expect(await state()).toMatchObject({ files: ['tools/decide.mjs'], state: 'trusted' });

    writeFileSync(script, 'process.exit(1);\n');
    expect(await state()).toMatchObject({ state: 'changed' });
    rmSync(script);
    expect(await state()).toMatchObject({ files: [], state: 'changed' });
  });

  it('covers no file outside the repo', async () => {
    const root = join(dir, 'repo');
    mkdirSync(root);
    writeFileSync(join(dir, 'decide.mjs'), '');
    const outside = JSON.stringify([process.execPath, '../decide.mjs', join(dir, 'decide.mjs')]);
    const naming = parseConfig(aiCompany.replace('["node", "tools/release-agent.mjs"]', outside));

    expect((await trustEntries(naming, root))[0]).toMatchObject({ files: [] });
  });

  it('trusts the same command only in the repo a person approved it in, by its real path', async () => {
    const approved = join(dir, 'approved');
    const other = join(dir, 'other');
    mkdirSync(approved);
    mkdirSync(other);
    await approve(config, approved);

    expect(await isTrusted(config, join(other, '..', 'approved'))).toBe(true);
    expect(await isTrusted(config, other)).toBe(false);

    await approve(config, other);
    expect(await isTrusted(config, approved)).toBe(true);
    renameSync(approved, join(dir, 'moved'));
    expect(await isTrusted(config, join(dir, 'moved'))).toBe(false);
  });

  it('keeps hashes in the config folder of the user, never in the repo and never the commands themselves', async () => {
    await approve(config);

    const stored = readFileSync(trustFile(), 'utf8');

    expect(readdirSync(dir)).toEqual([]);
    expect(stored).not.toContain('release-agent');
    expect(stored).not.toContain('support-agent');
    expect(JSON.parse(stored)).toEqual({
      [realpathSync.native(dir)]: [
        { name: 'agents.release.run', hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
        { name: 'agents.support.run', hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
      ],
    });
  });

  it('ignores a config folder given as a relative path, which would lead into the repo', () => {
    vi.stubEnv('XDG_CONFIG_HOME', '.config');
    vi.stubEnv('APPDATA', '.config');

    const standard = process.platform === 'win32' ? join('AppData', 'Roaming') : '.config';
    expect(trustFile()).toBe(join(homedir(), standard, 'notmycall', 'trust.json'));
    vi.unstubAllEnvs();
  });

  it.each(['not json', 'null', '[]', 'everything', 'nameless'])(
    'trusts nothing when the approvals file holds %s',
    async (content) => {
      const root = realpathSync.native(dir);
      const broken: Record<string, unknown> = { everything: { [root]: 'everything' }, nameless: { [root]: [null, {}] } };
      mkdirSync(dirname(trustFile()), { recursive: true });
      writeFileSync(trustFile(), content in broken ? JSON.stringify(broken[content]) : content);

      expect((await trustStatus(config, dir)).map(({ state }) => state)).toEqual(['new', 'new']);
    },
  );
});
