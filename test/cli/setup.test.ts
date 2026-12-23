import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import { buildPackage, cliRepo } from './binary.js';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', name), 'utf8');

describe('notmycall init, doctor and validate', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args);

  it('sets up an empty repo with init, which doctor then passes', () => {
    repo = cliRepo();

    expect(notmycall('doctor')).toEqual({
      status: 1,
      stdout:
        'fail  config\n      There is no NOTMYCALL.yml.\n' +
        'fail  rules\n      AGENTS.md has no notmycall rules block.\n' +
        'fail  mcp\n      .mcp.json has no notmycall server.\n' +
        'ok    server\n' +
        'Run notmycall init to add what is missing.\n',
      stderr: '',
    });

    const created = ['NOTMYCALL.yml', 'AGENTS.md', '.mcp.json', 'decisions/README.md'];
    const next = text('cli.init_next', { bin: 'notmycall' });
    expect(notmycall('init')).toEqual({
      status: 0,
      stdout: `${[...created.map((file) => `Created ${file}`), next].join('\n')}\n`,
      stderr: '',
    });
    expect(notmycall('init').stdout).toBe(`${[...created.map((file) => `Kept ${file}`), next].join('\n')}\n`);

    expect(notmycall('doctor')).toEqual({
      status: 0,
      stdout:
        'ok    config\nok    rules\nok    mcp\nok    server\nReady. Start a new agent session to load the tools.\n',
      stderr: '',
    });
    expect(JSON.parse(notmycall('doctor', '--json').stdout)).toEqual({
      ok: true,
      checks: [
        { check: 'config', ok: true },
        { check: 'rules', ok: true },
        { check: 'mcp', ok: true },
        { check: 'server', ok: true },
      ],
    });
  });

  it('starts the team file from CODEOWNERS, and says --force replaces a file that exists', () => {
    repo = cliRepo();
    repo.write('.github/CODEOWNERS', '* @sam\n');

    expect(notmycall('init', '--from', 'CODEOWNERS').stdout.split('\n')[0]).toBe('Created NOTMYCALL.yml');
    expect(readFileSync(join(repo.root, 'NOTMYCALL.yml'), 'utf8')).toContain('sam: { github: sam }');

    const kept = text('cli.init_from_kept', { file: 'NOTMYCALL.yml', codeowners: '.github/CODEOWNERS' });
    expect(notmycall('init', '--from', 'CODEOWNERS').stdout).toContain(`Kept decisions/README.md\n${kept}\n`);
  });

  it('points to --from and prints CODEOWNERS lines when it starts with one person in a repo that has CODEOWNERS', () => {
    repo = cliRepo();
    repo.write('CODEOWNERS', '* @sam\n');
    const hint = text('cli.init_codeowners', { codeowners: 'CODEOWNERS', file: 'NOTMYCALL.yml', bin: 'notmycall' });
    const next = text('cli.init_next', { bin: 'notmycall' });

    const guard = [
      text('cli.init_guard', { codeowners: 'CODEOWNERS' }),
      '/NOTMYCALL.yml  @sam',
      '/decisions/     @sam',
    ].join('\n');
    expect(notmycall('init').stdout).toContain(`Created decisions/README.md\n${hint}\n${guard}\n${next}\n`);
    expect(notmycall('init').stdout).not.toContain(hint);
  });

  it('names the agents whose setup files the repo already has, and sets one up with --agent', () => {
    repo = cliRepo();
    repo.write('.kiro/steering/product.md', '# Product\n');
    const found = text('cli.init_agent_found', { marker: '.kiro/', agent: 'Kiro', bin: 'notmycall', name: 'kiro' });

    expect(notmycall('init').stdout).toContain(`Created decisions/README.md\n${found}\n`);
    expect(notmycall('init', '--agent', 'kiro').stdout).toContain('Created .kiro/settings/mcp.json\n');
    expect(notmycall('init').stdout).not.toContain(found);
  });

  it('reports every problem of an invalid NOTMYCALL.yml in one run, each with its location, and exits 1', () => {
    repo = cliRepo(fixture('three-errors.yml'));
    const report = [
      'priorities.blocking.wait: 45 is not a duration. Use a number and a unit, such as 45s, 15m, 4h or 2d.',
      'limits.allow_urgent: expected true or false.',
      'areas[1].owner: unknown person "samm". Did you mean "sam"?',
      text('config.invalid_file', { file: 'NOTMYCALL.yml' }),
    ].join('\n');

    expect(notmycall('validate')).toEqual({ status: 1, stdout: `${report}\n`, stderr: '' });
    expect(notmycall('inbox')).toEqual({ status: 1, stdout: '', stderr: `${report}\n` });

    repo.write('NOTMYCALL.yml', fixture('example.yml'));
    expect(notmycall('validate')).toEqual({ status: 0, stdout: 'NOTMYCALL.yml is valid.\n', stderr: '' });
  });

  it('warns in validate, and still passes, when agents exist and nothing is kept for people', () => {
    repo = cliRepo(
      'people:\n  priya: { role: product }\nagents:\n  pm: { owner: priya, roles: [product] }\n' +
        'roles:\n  product: [scope]\ndefault: priya\n',
    );

    expect(notmycall('validate')).toEqual({
      status: 0,
      stdout: `NOTMYCALL.yml is valid.\nagents: ${text('config.nothing_people_only')}\n`,
      stderr: '',
    });
  });

  it('validates the setup of one person when there is no NOTMYCALL.yml', () => {
    repo = cliRepo();

    expect(notmycall('validate')).toEqual({
      status: 0,
      stdout: `${text('cli.validate_solo', { file: 'NOTMYCALL.yml', person: 'alex' })}\n`,
      stderr: '',
    });
  });

  it('reports each decision file that breaks the schema with its field', () => {
    repo = cliRepo(fixture('example.yml'));
    const guestCheckout = readFileSync(
      join(import.meta.dirname, '..', 'fixtures', 'decisions', '2027-01-12-guest-checkout.md'),
      'utf8',
    );
    const first = 'decisions/2027/01/2027-01-12-guest-checkout.md';
    repo.write('decisions/README.md', '# Decisions\n\nOne file per decision.\n');
    repo.write(first, guestCheckout);
    expect(notmycall('validate')).toEqual({
      status: 0,
      stdout: `NOTMYCALL.yml is valid.\n${text('cli.validate_decisions_one', { dir: 'decisions' })}\n`,
      stderr: '',
    });

    const refund = 'decisions/2027/02/2027-02-01-refund-window.md';
    const cart = 'decisions/2027/02/2027-02-02-cart-limit.md';
    const archive = 'decisions/archive/2026.md';
    const copy = 'decisions/imported/2027-01-12-guest-checkout.md';
    repo.write(
      refund,
      [
        '---',
        'status: done',
        'question: How long can customers ask for a refund?',
        'decision: 30 days',
        'decided_at: yesterday',
        'chosen_option: 0',
        '---',
        '',
      ].join('\n'),
    );
    repo.write(cart, '---\nquestion: [How many items fit in a cart?\n---\n');
    repo.write(
      archive,
      [
        '---',
        'archive: 2026',
        'decisions:',
        '  - id: 2026-05-04-cache-ttl',
        '    question: How long do we cache prices?',
        '  - id: 2027-01-12-guest-checkout',
        '    question: Should guests check out without an account?',
        '    decision: No, account required.',
        '---',
        '',
      ].join('\n'),
    );
    repo.write(copy, guestCheckout);

    const unclosed = 'Flow sequence in block collection must be sufficiently indented and end with a ]';
    const repeated = text('validate.repeated_id', { id: '2027-01-12-guest-checkout', file: first });
    expect(notmycall('validate')).toEqual({
      status: 1,
      stdout: [
        'NOTMYCALL.yml is valid.',
        `${refund}: status: expected one of assumed, decided, superseded.`,
        `${refund}: decided_at: ${text('validate.invalid_moment', { value: '"yesterday"' })}`,
        `${refund}: chosen_option: ${text('validate.invalid_option', { value: '0' })}`,
        `${cart}: ${text('config.yaml_syntax', { line: 3, column: 1, reason: unclosed })}`,
        `${archive}: decisions[0].decision: required. Add it.`,
        `${archive}: ${repeated}`,
        `${copy}: ${repeated}`,
        text('cli.validate_decisions_invalid', { bin: 'notmycall' }),
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  it('counts the ADRs and specs that sources names, and reports each one it cannot read', () => {
    const adr = (status: string) => `---\nstatus: ${status}\n---\n\n# Queue\n\n## Decision Outcome\n\nPostgres.\n`;
    repo = cliRepo(
      'people:\n  alex: {}\ndefault: alex\ndecisions_dir: docs/decisions\n' +
        'sources:\n  adrs: [docs/decisions/*.md]\n  specs: [specs/*.md]\n',
    );
    const none = text('cli.validate_sources_none', { file: 'NOTMYCALL.yml' });
    expect(notmycall('validate').stdout).toBe(`NOTMYCALL.yml is valid.\n${none}\n`);

    repo.write('docs/decisions/0001-queue.md', adr('accepted'));
    repo.write('docs/decisions/search.md', '---\nquestion: Which search?\ndecision: Postgres\n---\n');
    repo.write('specs/returns.md', '# Returns\n');
    expect(notmycall('validate')).toEqual({
      status: 0,
      stdout: [
        'NOTMYCALL.yml is valid.',
        text('cli.validate_decisions_one', { dir: 'docs/decisions' }),
        text('cli.validate_sources', { adrs: 1, specs: 1 }),
        '',
      ].join('\n'),
      stderr: '',
    });

    repo.write('docs/decisions/0002-cache.md', adr('parked'));
    expect(notmycall('validate')).toEqual({
      status: 1,
      stdout: [
        'NOTMYCALL.yml is valid.',
        `docs/decisions/0002-cache.md: ${text('sources.adr_status', { value: '"parked"' })}`,
        text('cli.validate_sources_invalid', { file: 'NOTMYCALL.yml', bin: 'notmycall' }),
        '',
      ].join('\n'),
      stderr: '',
    });
  });
});
