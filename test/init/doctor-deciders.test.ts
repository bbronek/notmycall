import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { type DoctorOptions, runDoctor } from '../../src/init.js';
import { trust, trustEntries } from '../../src/trust.js';
import { createRepo } from '../git-repo.js';
import { fakeClock, isolateFromGit } from '../engine/repo.js';
import { removeFolder } from '../remove-folder.js';

isolateFromGit();

function config(release: string[] = [process.execPath, 'tools/release.mjs']): string {
  return `version: 1

people:
  alex: { name: Alex Kim, role: tech-lead }

agents:
  cto: { owner: alex, roles: [tech-lead] }
  release: { owner: alex, roles: [release], run: ${JSON.stringify(release)} }

roles:
  tech-lead: [architecture]
  release: [versioning]

default: alex
`;
}

const decidersSession = {
  mcpServers: { notmycall: { command: 'notmycall', args: ['mcp', '--agent', 'cto'] } },
};

describe('runDoctor with agent deciders', () => {
  let repo: ReturnType<typeof createRepo> & { root: string };
  let bin: string | undefined;

  afterEach(() => {
    repo.remove();
    if (bin !== undefined) removeFolder(bin);
    bin = undefined;
  });

  function setUp(file = config()) {
    const created = createRepo();
    created.git('config', 'user.name', 'Priya Patel');
    repo = { ...created, root: created.git('rev-parse', '--show-toplevel').trim() };
    repo.write('NOTMYCALL.yml', file);
  }

  async function trustAll() {
    await trust(await trustEntries(await loadConfig(repo.root), repo.root), repo.root);
  }

  async function deciders(options: Partial<DoctorOptions> = {}) {
    const { checks } = await runDoctor(repo.root, { ...fakeClock('2027-01-12T10:09:41Z'), env: {}, ...options });
    return checks.filter(({ check }) => check.startsWith('agents.'));
  }

  it('names one fix for each agent decider that cannot be reached', async () => {
    setUp();

    expect(await deciders()).toEqual([
      {
        check: 'agents.cto',
        ok: false,
        fix:
          'No MCP entry in this repo starts the server as cto. ' +
          'Start the session that answers as cto with notmycall mcp --agent cto.',
      },
      {
        check: 'agents.release',
        ok: false,
        fix:
          'agents.release.run is not trusted on this machine. Stop and ask the person to read it in NOTMYCALL.yml ' +
          'and approve it with notmycall trust. Never approve it for them.',
      },
    ]);
  });

  it('passes each agent decider once its session, approval and command are in place', async () => {
    setUp();
    repo.write('.mcp.json', JSON.stringify(decidersSession));
    await trustAll();

    expect(await deciders()).toEqual([
      { check: 'agents.cto', ok: true },
      { check: 'agents.release', ok: true },
    ]);
  });

  it('names a command that is not on PATH', async () => {
    setUp(config(['release-agent', '--json']));
    await trustAll();

    expect((await deciders({ env: { PATH: tmpdir() } }))[1]).toEqual({
      check: 'agents.release',
      ok: false,
      fix:
        'release-agent, the command of release, is not found. ' +
        'Install it, or fix agents.release.run in NOTMYCALL.yml.',
    });
  });

  it.each([
    ['linux', 'release-agent', { PATH: '' }],
    ['win32', 'release-agent.CMD', { Path: '', PATHEXT: '.EXE;.CMD' }],
  ] as const)('finds a command on PATH on %s', async (platform, name, env) => {
    setUp(config(['release-agent', '--json']));
    await trustAll();
    const cache = join('node_modules', '.cache');
    mkdirSync(cache, { recursive: true });
    bin = mkdtempSync(join(cache, 'notmycall-bin-'));
    writeFileSync(join(bin, name), '');
    const delimiter = platform === 'win32' ? ';' : ':';
    const path = `${join(bin, 'missing')}${delimiter}${bin}`;
    const withPath = Object.fromEntries(Object.entries(env).map(([key, value]) => [key, value || path]));

    expect((await deciders({ env: withPath, platform }))[1]).toEqual({ check: 'agents.release', ok: true });
  });
});
