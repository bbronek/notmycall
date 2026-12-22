import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runDoctor, runInit } from '../../src/init.js';
import { text } from '../../src/texts.js';
import { NotMyCallError } from '../../src/types.js';
import { createRepo } from '../git-repo.js';
import { fakeClock, isolateFromGit } from '../engine/repo.js';
import { removeFolder } from '../remove-folder.js';

isolateFromGit();

const clock = fakeClock('2027-01-12T10:09:41Z');

const RULES = `<!-- notmycall:start -->\n${text('init.rules')}\n<!-- notmycall:end -->`;
const SERVER = { command: 'notmycall', args: ['mcp'] };

describe('runInit', () => {
  let repo: ReturnType<typeof initRepo>;

  afterEach(() => {
    vi.stubEnv('GIT_CONFIG_GLOBAL', undefined);
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', undefined);
    repo.remove();
  });

  function initRepo(userName?: string) {
    const created = createRepo();
    if (userName !== undefined) created.git('config', 'user.name', userName);
    const root = created.git('rev-parse', '--show-toplevel').trim();
    return { ...created, root, read: (file: string) => readFileSync(join(root, file), 'utf8') };
  }

  function snapshot(): Record<string, string> {
    const files = readdirSync(repo.root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(repo.root, join(entry.parentPath, entry.name)))
      .filter((file) => file.split(sep)[0] !== '.git');
    return Object.fromEntries(files.map((file) => [file, readFileSync(join(repo.root, file), 'utf8')]));
  }

  it('sets up an empty repo that doctor passes, and a second run changes nothing', async () => {
    repo = initRepo('Alex');

    expect(await runInit(repo.root)).toEqual({
      files: [
        { file: 'NOTMYCALL.yml', action: 'created' },
        { file: 'AGENTS.md', action: 'created' },
        { file: '.mcp.json', action: 'created' },
        { file: 'decisions/README.md', action: 'created' },
      ],
    });
    expect(repo.read('NOTMYCALL.yml')).toBe(
      [
        `# ${text('init.config_intro')}`,
        'version: 1',
        '',
        'people:',
        '  alex: { name: Alex }',
        '',
        ...text('init.config_areas_example').split('\n').map((line) => `# ${line}`),
        '',
        `# ${text('init.config_default')}`,
        'default: alex',
        '',
      ].join('\n'),
    );
    expect(repo.read('AGENTS.md')).toBe(`${RULES}\n`);
    expect(JSON.parse(repo.read('.mcp.json'))).toEqual({ mcpServers: { notmycall: SERVER } });
    expect(repo.read('decisions/README.md')).toBe(
      text('init.decisions_readme', { bin: 'notmycall', config: 'NOTMYCALL.yml' }),
    );

    const before = snapshot();
    expect((await runInit(repo.root)).files.map(({ action }) => action)).toEqual(['kept', 'kept', 'kept', 'kept']);
    expect(snapshot()).toEqual(before);

    expect(await runDoctor(repo.root, clock)).toEqual({
      ok: true,
      checks: ['config', 'rules', 'mcp', 'server'].map((check) => ({ check, ok: true })),
    });
  });

  it('keeps an existing config, server entry and decisions README unless forced', async () => {
    repo = initRepo('Priya Patel');
    const team = 'people:\n  sam: { role: product }\ndefault: sam\ndecisions_dir: docs/decisions\n';
    const servers = { mcpServers: { notmycall: { command: 'node', args: ['bin/notmycall.js', 'mcp'] } } };
    repo.write('.github/NOTMYCALL.yml', team);
    repo.write('.mcp.json', JSON.stringify(servers));
    repo.write('docs/decisions/README.md', '# Our decisions\n');

    expect(await runInit(repo.root)).toEqual({
      files: [
        { file: '.github/NOTMYCALL.yml', action: 'kept' },
        { file: 'AGENTS.md', action: 'created' },
        { file: '.mcp.json', action: 'kept' },
        { file: 'docs/decisions/README.md', action: 'kept' },
      ],
    });
    expect(repo.read('.github/NOTMYCALL.yml')).toBe(team);
    expect(repo.read('.mcp.json')).toBe(JSON.stringify(servers));
    expect(repo.read('docs/decisions/README.md')).toBe('# Our decisions\n');

    expect(await runInit(repo.root, { force: true })).toEqual({
      files: [
        { file: '.github/NOTMYCALL.yml', action: 'updated' },
        { file: 'AGENTS.md', action: 'kept' },
        { file: '.mcp.json', action: 'updated' },
        { file: 'decisions/README.md', action: 'created' },
      ],
    });
    expect(repo.read('.github/NOTMYCALL.yml')).toContain('priya-patel: { name: Priya Patel }');
    expect(JSON.parse(repo.read('.mcp.json'))).toEqual({ mcpServers: { notmycall: SERVER } });
    expect(repo.read('docs/decisions/README.md')).toBe('# Our decisions\n');
  });

  it('starts only an installed copy, with or without a package.json, so nothing is ever downloaded', async () => {
    repo = initRepo('Priya');
    await runInit(repo.root);
    expect(JSON.parse(repo.read('.mcp.json')).mcpServers.notmycall).toEqual(SERVER);

    repo.write('package.json', '{}\n');
    await runInit(repo.root, { force: true });
    expect(JSON.parse(repo.read('.mcp.json')).mcpServers.notmycall).toEqual(SERVER);
  });

  it('adds its server to an existing .mcp.json and keeps the other servers', async () => {
    repo = initRepo('Priya');
    const other = { command: 'uvx', args: ['mcp-server-git'] };
    repo.write('.mcp.json', JSON.stringify({ mcpServers: { git: other }, inputs: [] }, null, 2).replaceAll('\n', '\r\n'));

    await runInit(repo.root);

    const content = repo.read('.mcp.json');
    expect(JSON.parse(content)).toEqual({ mcpServers: { git: other, notmycall: SERVER }, inputs: [] });
    expect(content.split('\r\n').length).toBe(content.split('\n').length);
  });

  it('appends the rules to AGENTS.md and to an existing CLAUDE.md, and updates them in place', async () => {
    repo = initRepo('Priya');
    repo.write('AGENTS.md', '# Contributing\r\n\r\nRun npm test.');
    repo.write(
      'CLAUDE.md',
      '# Notes\n\n<!-- notmycall:start -->\n## Decisions (notmycall)\n\n- Old rule.\n<!-- notmycall:end -->\n\nMore notes.\n',
    );

    await runInit(repo.root);

    expect(repo.read('AGENTS.md')).toBe(`# Contributing\r\n\r\nRun npm test.\r\n\r\n${RULES.replaceAll('\n', '\r\n')}\r\n`);
    expect(repo.read('CLAUDE.md')).toBe(`# Notes\n\n${RULES}\n\nMore notes.\n`);
  });

  it('writes nothing at all when one of its files would land outside the repo through a link', async () => {
    repo = initRepo('Alex');
    const outside = mkdtempSync(join(tmpdir(), 'notmycall-'));
    try {
      symlinkSync(outside, join(repo.root, 'decisions'), 'junction');

      await expect(runInit(repo.root)).rejects.toThrow('is a link that leads out of');

      expect(readdirSync(outside)).toEqual([]);
      expect(readdirSync(repo.root).sort()).toEqual(['.git', 'decisions']);
    } finally {
      removeFolder(outside);
    }
  });

  it.skipIf(process.platform === 'win32')('edits AGENTS.md through a link only inside the repo', async () => {
    repo = initRepo('Alex');
    const outside = mkdtempSync(join(tmpdir(), 'notmycall-'));
    try {
      for (const target of [join(outside, 'notes.md'), join(outside, 'missing.md')]) {
        if (target.endsWith('notes.md')) writeFileSync(target, 'Mine\n');
        symlinkSync(target, join(repo.root, 'AGENTS.md'));
        await expect(runInit(repo.root)).rejects.toThrow('is a link that leads out of');
        rmSync(join(repo.root, 'AGENTS.md'));
      }
      expect(readdirSync(outside)).toEqual(['notes.md']);
      expect(readFileSync(join(outside, 'notes.md'), 'utf8')).toBe('Mine\n');

      repo.write('RULES.md', 'Ours\n');
      symlinkSync('RULES.md', join(repo.root, 'AGENTS.md'));
      await runInit(repo.root);
      expect(repo.read('RULES.md')).toContain(RULES);
    } finally {
      removeFolder(outside);
    }
  });

  it('keeps the text after a start marker that lost its end marker', async () => {
    repo = initRepo('Priya');
    repo.write('AGENTS.md', '# Top\n\n<!-- notmycall:start -->\n\nRun npm test before you commit.\n');

    await runInit(repo.root);
    const first = repo.read('AGENTS.md');
    const { files } = await runInit(repo.root);

    expect(first).toBe(`# Top\n\n<!-- notmycall:start -->\n\nRun npm test before you commit.\n\n${RULES}\n`);
    expect(files.find(({ file }) => file === 'AGENTS.md')).toEqual({ file: 'AGENTS.md', action: 'kept' });
    expect(repo.read('AGENTS.md')).toBe(first);
  });

  it('reads an .mcp.json that starts with a byte order mark', async () => {
    repo = initRepo('Priya');
    repo.write('.mcp.json', '\uFEFF{ "mcpServers": {} }');

    await runInit(repo.root);

    expect(JSON.parse(repo.read('.mcp.json'))).toEqual({ mcpServers: { notmycall: SERVER } });
  });

  it('leaves the agent rules and .mcp.json alone when told to', async () => {
    repo = initRepo('Priya');

    const { files } = await runInit(repo.root, { rules: false, mcp: false });

    expect(files.map(({ file }) => file)).toEqual(['NOTMYCALL.yml', 'decisions/README.md']);
    expect(Object.keys(snapshot()).sort()).toEqual(['NOTMYCALL.yml', join('decisions', 'README.md')]);
  });

  it.each([
    ['an invalid NOTMYCALL.yml', 'NOTMYCALL.yml', 'people: {}\ndefault: samm\n', 'default: unknown person "samm"'],
    ['an .mcp.json that is not JSON', '.mcp.json', '{ "mcpServers": ', text('init.mcp_invalid', { file: '.mcp.json', bin: 'notmycall' })],
    ['an .mcp.json without a map of servers', '.mcp.json', '{ "mcpServers": [] }', 'is not a JSON object'],
  ])('refuses %s and writes nothing', async (_, file, content, message) => {
    repo = initRepo('Priya');
    repo.write(file, content);

    const refusal = runInit(repo.root);

    await expect(refusal).rejects.toThrow(NotMyCallError);
    await expect(refusal).rejects.toThrow(message);
    expect(Object.keys(snapshot())).toEqual([file]);
  });
});
