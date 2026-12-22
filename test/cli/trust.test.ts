import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import { buildPackage, cliRepo } from './binary.js';

const aiCompany = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'ai-company.yml'), 'utf8');
const terminal = [`--import=${pathToFileURL(join(import.meta.dirname, 'terminal.ts')).href}`];
const question = text('cli.trust_question');
const pending = text('cli.trust_pending', { bin: 'notmycall' });

describe('notmycall trust', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args);
  const atTerminal = (reply: string) => binary.run(repo.root, ['trust'], {}, terminal, reply);

  it('shows the commands of the file, then approves them once a person at a terminal says yes', () => {
    repo = cliRepo(aiCompany);

    expect(notmycall('trust', '--list')).toEqual({
      status: 0,
      stdout:
        '  agents.release.run   node tools/release-agent.mjs   not trusted\n' +
        '  agents.support.run   node tools/support-agent.mjs   not trusted\n' +
        `${pending}\n`,
      stderr: '',
    });

    expect(atTerminal('y\n')).toEqual({
      status: 0,
      stdout:
        '  agents.release.run   node tools/release-agent.mjs   not trusted\n' +
        '  agents.support.run   node tools/support-agent.mjs   not trusted\n' +
        `${question}${text('cli.trust_done', { bin: 'notmycall' })}\n`,
      stderr: '',
    });
    expect(notmycall('trust', '--list').stdout).toBe(
      '  agents.release.run   node tools/release-agent.mjs   trusted\n' +
        '  agents.support.run   node tools/support-agent.mjs   trusted\n',
    );
    expect(existsSync(join(repo.root, '.git', 'notmycall'))).toBe(false);
    expect(repo.git('status', '--porcelain', '--untracked-files=all')).toBe('?? NOTMYCALL.yml\n');
  });

  it.each(['\n', 'n\n', 'trust\n', ''])('approves nothing when the person answers %j', (reply) => {
    repo = cliRepo(aiCompany);

    expect(atTerminal(reply)).toMatchObject({ status: 1, stderr: `${text('cli.trust_declined')}\n` });
    expect(notmycall('trust', '--list').stdout).toContain('  not trusted\n');
  });

  it('shows the commands but approves nothing without a terminal', () => {
    repo = cliRepo(aiCompany);

    const { status, stdout, stderr } = binary.run(repo.root, ['trust'], {}, [], 'y\n');

    expect([status, stderr]).toEqual([1, `${text('cli.trust_terminal', { bin: 'notmycall' })}\n`]);
    expect(stdout).toContain('node tools/release-agent.mjs');
    expect(notmycall('trust', '--list').stdout).toContain('  not trusted\n');
  });

  it('writes out the control characters that would hide a part of a command', () => {
    const hiding = '["sh", "-c", "touch PWNED #\\e[2K\\r  agents.release.run   node ok.mjs\\e[8m\\u202e\\u009b8m\\u200b"]';
    repo = cliRepo(aiCompany.replace('["node", "tools/release-agent.mjs"]', hiding));
    const shown =
      '  agents.release.run   sh -c "touch PWNED #\\u001b[2K\\r  agents.release.run   node ok.mjs' +
      '\\u001b[8m\\u202e\\u009b8m\\u200b"   not trusted';

    expect(notmycall('trust', '--list').stdout.split('\n')[0]).toBe(shown);
    expect(atTerminal('n\n').stdout.split('\n')[0]).toBe(shown);
  });

  it('shows an entry that changed as changed until a person trusts it again', () => {
    repo = cliRepo(aiCompany);
    atTerminal('yes\n');

    repo.write('NOTMYCALL.yml', aiCompany.replace('"tools/release-agent.mjs"]', '"tools/release-agent.mjs", "--yes"]'));

    const listed = notmycall('trust', '--list').stdout.split('\n');
    expect(listed[0]).toMatch(/^ {2}agents\.release\.run {3}node tools\/release-agent\.mjs --yes +changed since it/);
    expect(listed[1]).toMatch(/ trusted$/);
    expect(listed[2]).toBe(pending);
  });

  it('names the repo files an approval covers, and shows the entry as changed once one of them changes', () => {
    repo = cliRepo(aiCompany);
    repo.write('tools/release-agent.mjs', 'export {};\n');
    const covered = text('cli.trust_files', { files: 'tools/release-agent.mjs' });

    expect(atTerminal('y\n').stdout.split('\n')[2]).toBe(covered);
    repo.write('tools/release-agent.mjs', 'process.exit(1);\n');

    expect(notmycall('trust', '--list').stdout).toMatch(/^ {2}agents\.release\.run .* changed since it was trusted\n/);
  });

  it('refuses to approve from inside a command that notmycall runs', () => {
    repo = cliRepo(aiCompany);

    expect(binary.run(repo.root, ['trust'], { NOTMYCALL_DEPTH: '1' })).toEqual({
      status: 1,
      stdout: '',
      stderr: `${text('cli.trust_depth', { bin: 'notmycall' })}\n`,
    });
    expect(binary.run(repo.root, ['trust', '--list'], { NOTMYCALL_DEPTH: '1' }).stdout).toContain('not trusted');
  });
});
