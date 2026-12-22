import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENTS, type AgentName, runInit } from '../../src/init.js';
import { createRepo } from '../git-repo.js';
import { isolateFromGit } from '../engine/repo.js';
import { removeFolder } from '../remove-folder.js';

isolateFromGit();

const SERVER = { command: 'notmycall', args: ['mcp'] };

describe('init and the agents of a repo', () => {
  let repo: ReturnType<typeof initRepo>;

  afterEach(() => {
    vi.unstubAllEnvs();
    repo.remove();
  });

  function initRepo() {
    const created = createRepo();
    created.git('config', 'user.name', 'Alex');
    const root = created.git('rev-parse', '--show-toplevel').trim();
    return {
      ...created,
      root,
      read: (file: string) => readFileSync(join(root, file), 'utf8'),
      json: (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8').replace(/^﻿/, '')),
    };
  }

  it('names the agents whose setup files the repo already has', async () => {
    repo = initRepo();
    mkdirSync(join(repo.root, '.cursor'));
    repo.write('.gemini/settings.json', '{}\n');
    repo.write('opencode.json', '{}\n');
    repo.write('.zed', 'not a folder\n');

    expect((await runInit(repo.root)).found).toEqual(['cursor', 'gemini', 'opencode']);
  });

  it('writes the server into the file of each agent it can edit, and keeps what the file held', async () => {
    repo = initRepo();
    const git = { command: 'uvx', args: ['mcp-server-git'] };
    repo.write('.cursor/mcp.json', JSON.stringify({ mcpServers: { git } }, null, 2).replaceAll('\n', '\r\n'));
    repo.write('.gemini/settings.json', '﻿{ "theme": "GitHub" }');

    const { files, byHand } = await runInit(repo.root, { agents: ['cursor', 'gemini', 'kiro', 'opencode', 'roo'] });

    expect(files.slice(3, -1)).toEqual([
      { file: '.cursor/mcp.json', action: 'updated' },
      { file: '.gemini/settings.json', action: 'updated' },
      { file: '.kiro/settings/mcp.json', action: 'created' },
      { file: 'opencode.json', action: 'created' },
      { file: '.roo/mcp.json', action: 'created' },
    ]);
    expect(byHand).toBeUndefined();
    expect(repo.json('.cursor/mcp.json')).toEqual({ mcpServers: { git, notmycall: SERVER } });
    expect(repo.read('.cursor/mcp.json').split('\r\n').length).toBe(repo.read('.cursor/mcp.json').split('\n').length);
    expect(repo.json('.gemini/settings.json')).toEqual({ theme: 'GitHub', mcpServers: { notmycall: SERVER } });
    expect(repo.json('.kiro/settings/mcp.json')).toEqual({ mcpServers: { notmycall: SERVER } });
    expect(repo.json('.roo/mcp.json')).toEqual({ mcpServers: { notmycall: SERVER } });
    expect(repo.json('opencode.json')).toEqual({
      mcp: { servers: { notmycall: { type: 'local', command: [SERVER.command, ...SERVER.args] } } },
    });
  });

  it('keeps an entry an agent file already has unless forced, and a second run changes nothing', async () => {
    repo = initRepo();
    const own = { mcpServers: { notmycall: { command: 'node', args: ['dist/cli.js', 'mcp'] } } };
    repo.write('.cursor/mcp.json', JSON.stringify(own));

    await runInit(repo.root, { agents: ['cursor', 'roo'] });
    const roo = repo.read('.roo/mcp.json');
    const { files } = await runInit(repo.root, { agents: ['cursor', 'roo'] });

    expect(files.filter(({ action }) => action !== 'kept')).toEqual([]);
    expect(repo.read('.cursor/mcp.json')).toBe(JSON.stringify(own));
    expect(repo.read('.roo/mcp.json')).toBe(roo);

    await runInit(repo.root, { agents: ['cursor'], force: true });
    expect(repo.json('.cursor/mcp.json')).toEqual({ mcpServers: { notmycall: SERVER } });
  });

  it('prints the entry for an agent whose file it does not edit, and writes nothing for it', async () => {
    repo = initRepo();

    const { files, byHand } = await runInit(repo.root, { agents: ['codex', 'windsurf', 'zed'] });

    expect(files.map(({ file }) => file)).toEqual(['NOTMYCALL.yml', 'AGENTS.md', '.mcp.json', 'decisions/README.md']);
    expect(byHand).toEqual([
      {
        agent: 'codex',
        reason: 'not-edited',
        entry: '[mcp_servers.notmycall]\ncommand = "notmycall"\nargs = ["mcp"]',
      },
      {
        agent: 'windsurf',
        reason: 'not-edited',
        entry: JSON.stringify({ mcpServers: { notmycall: SERVER } }, null, 2),
      },
      {
        agent: 'zed',
        reason: 'not-edited',
        entry: JSON.stringify({ context_servers: { notmycall: SERVER } }, null, 2),
      },
    ]);
  });

  it.each([
    ['is not JSON, as a settings file with comments is', '{\n  // my settings\n  "theme": "GitHub"\n}\n'],
    ['holds a list where the map of servers belongs', '{ "mcpServers": [] }\n'],
  ])('leaves an agent file alone that %s, and prints the entry to add', async (_, content) => {
    repo = initRepo();
    repo.write('.gemini/settings.json', content);

    const { files, byHand } = await runInit(repo.root, { agents: ['gemini'] });

    expect(files.map(({ file }) => file)).not.toContain('.gemini/settings.json');
    expect(repo.read('.gemini/settings.json')).toBe(content);
    expect(byHand).toEqual([
      { agent: 'gemini', reason: 'not-json', entry: JSON.stringify({ mcpServers: { notmycall: SERVER } }, null, 2) },
    ]);
  });

  it('writes every agent file inside the repo and nothing in the home directory', async () => {
    repo = initRepo();
    const home = mkdtempSync(join(tmpdir(), 'notmycall-home-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    try {
      await runInit(repo.root, { agents: Object.keys(AGENTS) as AgentName[] });
      expect(readdirSync(home)).toEqual([]);
    } finally {
      removeFolder(home);
    }
  });
});
