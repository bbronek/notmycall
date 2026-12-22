import { afterEach, describe, expect, it } from 'vitest';
import { TEXTS, text } from '../../src/texts.js';
import { buildPackage, cliRepo } from './binary.js';

const NAMES = { bin: 'notmycall', config: 'NOTMYCALL.yml' };
const COMMAND = /^ {2}([a-z]+)/gm;

describe('the notmycall command line', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  it.each([
    ['a mistyped command', ['inbx'], text('cli.command_unknown', { name: 'inbx', suggestion: 'inbox' })],
    [
      'a word that is neither a command nor a path',
      ['stats'],
      text('cli.command_none', { name: 'stats', bin: 'notmycall' }),
    ],
    [
      'such a word with the options of who',
      ['billing', '--kind', 'scope'],
      text('cli.command_none', { name: 'billing', bin: 'notmycall' }),
    ],
    ['a question with no text', ['ask'], text('cli.arguments', { bin: 'notmycall', command: 'ask', expected: '<question>' })],
    [
      'a kind that is not one',
      ['who', '--kind', 'Scope'],
      `--kind: ${text('config.invalid_kind', { value: '"Scope"' })}`,
    ],
    [
      'an unknown priority',
      ['ask', 'Ship it?', '--priority', 'soon'],
      `--priority: ${text('config.expected_one_of', { values: 'fyi, can-wait, blocking, urgent' })}`,
    ],
    ['an option it does not know', ['who', '--since', '30d'], "Unknown option '--since'.\n"],
    ['an argument a command does not take', ['inbox', 'everything'], 'Unexpected argument'],
    [
      'init from a file other than CODEOWNERS',
      ['init', '--from', 'DECIDERS.md'],
      text('cli.init_from_unknown', { value: 'DECIDERS.md' }),
    ],
    [
      'a preset init does not know',
      ['init', '--preset', 'startup'],
      text('init.preset_unknown', { presets: 'ai-company, hybrid-team', value: 'startup' }),
    ],
    [
      'init from a preset and from CODEOWNERS at once',
      ['init', '--preset', 'ai-company', '--from', 'CODEOWNERS'],
      text('init.preset_and_from'),
    ],
    [
      'an agent init does not know',
      ['init', '--agent', 'cursor', '--agent', 'vim'],
      text('cli.init_agent_unknown', {
        agents: 'codex, cursor, gemini, kiro, opencode, roo, windsurf, zed',
        value: 'vim',
      }),
    ],
    ['why with no path', ['why'], text('cli.arguments', { bin: 'notmycall', command: 'why', expected: '<path>...' })],
    ['why with a path above the repo', ['why', 'app', '../away'], text('cli.why_outside', { path: '../away' })],
    ['why with a Windows path', ['why', 'C:\\Users\\alex'], text('cli.why_outside', { path: 'C:\\Users\\alex' })],
    ['why with an absolute path', ['why', '/home/alex/app'], text('cli.why_outside', { path: '/home/alex/app' })],
    [
      'a log status that is not one',
      ['log', '--status', 'open'],
      text('history.status_unknown', { value: 'open', statuses: 'assumed, decided, overturned, superseded' }),
    ],
    [
      'a branch log with a query',
      ['log', 'ranking', '--base', 'main'],
      text('cli.log_alone', { option: '--base <ref>' }),
    ],
    ['a summary of a branch', ['log', '--summary', '--base', 'main'], text('cli.log_alone', { option: '--summary' })],
    [
      'a log date that is not one',
      ['log', '--since', '2027-02-30'],
      text('history.time_invalid', { field: 'since', value: '2027-02-30' }),
    ],
  ])('refuses %s with exit code 2', (_, args, message) => {
    repo = cliRepo();

    const run = binary.run(repo.root, args);
    expect(run.status).toBe(2);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain(message);
    expect(run.stderr).toMatch(/\nSee notmycall( \w+)? --help\.\n$/);
  });

  it('lists the commands when asked for help, and with exit code 2 when none is named', () => {
    repo = cliRepo();
    const stdout = `${text('cli.usage', NAMES)}\n`;

    expect(binary.run(repo.root, ['--help'])).toEqual({ status: 0, stdout, stderr: '' });
    expect(binary.run(repo.root, ['help'])).toEqual({ status: 0, stdout, stderr: '' });
    expect(binary.run(repo.root, [])).toEqual({ status: 2, stdout: '', stderr: stdout });
  });

  it('shows the options of every command it lists', () => {
    repo = cliRepo();
    const listed = [...text('cli.usage', NAMES).matchAll(COMMAND)].map(([, name]) => name!);

    expect(listed.sort()).toEqual(Object.keys(TEXTS).flatMap((key) => /^usage\.(.*)/.exec(key)?.[1] ?? []));
    expect(binary.run(repo.root, ['ask', '-h'])).toEqual({
      status: 0,
      stdout: `${text('usage.ask', NAMES)}\n`,
      stderr: '',
    });
  });

  it('takes a word close to a command as a path when the repo has it', () => {
    repo = cliRepo();
    repo.write('logs/today.txt', '');

    expect(binary.run(repo.root, ['logs']).stdout).toMatch(/^alex decides/);
  });

  it('says who decides about a path the repo has, or that reads as a path or a glob, without the word who', () => {
    repo = cliRepo();
    repo.write('Makefile', '');

    for (const args of [['Makefile'], ['billing/'], ['app\\billing'], ['cart.rb'], ['*'], ['--kind', 'scope']]) {
      expect(binary.run(repo.root, args).stdout, args[0]).toMatch(/^alex decides/);
    }
    expect(binary.run(repo.root, ['who', 'billing']).stdout).toMatch(/^alex decides/);
  });
});
