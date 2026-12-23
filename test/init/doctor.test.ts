import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/config.js';
import { runDoctor, runInit } from '../../src/init.js';
import { text } from '../../src/texts.js';
import { createRepo } from '../git-repo.js';
import { fakeClock, isolateFromGit } from '../engine/repo.js';

isolateFromGit();

const clock = fakeClock('2027-01-12T10:09:41Z');

describe('runDoctor', () => {
  let repo: ReturnType<typeof doctorRepo>;

  afterEach(() => {
    repo.remove();
  });

  function doctorRepo() {
    const created = createRepo();
    created.git('config', 'user.name', 'Priya Patel');
    return { ...created, root: created.git('rev-parse', '--show-toplevel').trim() };
  }

  it('names the fix for each check that fails in a repo nobody set up', async () => {
    repo = doctorRepo();

    expect(await runDoctor(repo.root, clock)).toEqual({
      ok: false,
      checks: [
        { check: 'config', ok: false, fix: 'There is no NOTMYCALL.yml. Run notmycall init to add it.' },
        { check: 'rules', ok: false, fix: 'AGENTS.md has no notmycall rules block. Run notmycall init to add it.' },
        { check: 'mcp', ok: false, fix: '.mcp.json has no notmycall server. Run notmycall init to add it.' },
        { check: 'server', ok: true },
      ],
    });
  });

  it('suggests the sources of a repo with ADRs whose config names none, and changes nothing', async () => {
    const config = 'people:\n  priya: {}\ndefault: priya\n';
    repo = doctorRepo();
    repo.write('NOTMYCALL.yml', config);
    await runInit(repo.root);
    expect(await runDoctor(repo.root, clock)).not.toHaveProperty('suggestions');

    repo.write('doc/adr/0001-queue.md', '# 1. Queue\n\n## Status\n\nAccepted\n\n## Decision\n\nPostgres.\n');
    const { ok, suggestions = [] } = await runDoctor(repo.root, clock);
    const [intro, section] = suggestions[0]!.split('\n\n');

    expect(ok).toBe(true);
    expect(suggestions).toHaveLength(1);
    expect(intro).toBe(text('doctor.sources', { file: 'NOTMYCALL.yml' }));
    expect(parseConfig(`${config}${section}\n`).sources).toEqual({ adrs: ['doc/adr/**/*.md'], specs: [] });
    expect(readFileSync(join(repo.root, 'NOTMYCALL.yml'), 'utf8')).toBe(config);

    repo.write('NOTMYCALL.yml', `${config}${section}\n`);
    expect(await runDoctor(repo.root, clock)).not.toHaveProperty('suggestions');
  });

  it('names an invalid config by its path in the repo, so the output holds no home folder', async () => {
    repo = doctorRepo();
    repo.write('.github/NOTMYCALL.yml', 'people: [\n');

    const [config] = (await runDoctor(repo.root, clock)).checks;
    expect(config).toMatchObject({ check: 'config', ok: false });
    expect(JSON.stringify(config)).toContain('Fix these in .github/NOTMYCALL.yml.');
    expect(JSON.stringify(config)).not.toContain(JSON.stringify(repo.root).slice(1, -1));
  });

  it('wants the rules in CLAUDE.md as well when the repo has one', async () => {
    repo = doctorRepo();
    await runInit(repo.root);
    repo.write('CLAUDE.md', '# Notes\n');

    expect((await runDoctor(repo.root, clock)).checks[1]).toEqual({
      check: 'rules',
      ok: false,
      fix: 'CLAUDE.md has no notmycall rules block. Run notmycall init to add it.',
    });
  });

  it.each([
    ['is not JSON', '{ "mcpServers": ', text('init.mcp_invalid', { file: '.mcp.json', bin: 'notmycall' })],
    [
      'lists other servers only',
      '{ "mcpServers": { "git": { "command": "uvx", "args": ["mcp-server-git"] } } }',
      '.mcp.json has no notmycall server. Run notmycall init to add it.',
    ],
  ])('fails the mcp check when .mcp.json %s', async (_, content, fix) => {
    repo = doctorRepo();
    await runInit(repo.root);
    repo.write('.mcp.json', content);

    expect((await runDoctor(repo.root, clock)).checks[2]).toEqual({ check: 'mcp', ok: false, fix });
  });

  it('accepts the npx entry that an older init wrote, which init keeps', async () => {
    repo = doctorRepo();
    const older = { mcpServers: { notmycall: { command: 'npx', args: ['--no', 'notmycall', 'mcp'] } } };
    repo.write('.mcp.json', JSON.stringify(older));

    const { files } = await runInit(repo.root);
    expect(files).toContainEqual({ file: '.mcp.json', action: 'kept' });
    expect((await runDoctor(repo.root, clock)).checks[2]).toEqual({ check: 'mcp', ok: true });
  });

  it('checks the server entry in the file of each agent the repo has, and only those', async () => {
    repo = doctorRepo();
    await runInit(repo.root, { agents: ['cursor'] });
    repo.write('opencode.json', '{ "mcp": { "servers": {} } }\n');
    repo.write('.gemini/settings.json', '{\n  // comments are not JSON\n}\n');
    repo.write('.codex/config.toml', '[mcp_servers.git]\n');

    const { ok, checks } = await runDoctor(repo.root, clock);

    expect(ok).toBe(false);
    const names = ['config', 'rules', 'mcp', 'cursor', 'gemini', 'opencode', 'server'];
    expect(checks.map(({ check }) => check)).toEqual(names);
    const vars = { name: 'notmycall', bin: 'notmycall' };
    expect(checks.slice(3, -1)).toEqual([
      { check: 'cursor', ok: true },
      {
        check: 'gemini',
        ok: false,
        fix: text('doctor.agent_unreadable', { ...vars, file: '.gemini/settings.json', agent: 'gemini' }),
      },
      {
        check: 'opencode',
        ok: false,
        fix: text('doctor.agent_missing', { ...vars, file: 'opencode.json', agent: 'opencode' }),
      },
    ]);

    await runInit(repo.root, { agents: ['opencode'] });
    expect((await runDoctor(repo.root, clock)).checks.find(({ check }) => check === 'opencode')?.ok).toBe(true);
  });
});
