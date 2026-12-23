import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configWarnings,
  findConfigFile,
  loadConfig,
  parseConfig,
  parseDuration,
  peopleOnlyKinds,
  soloConfig,
  whoAmI,
} from '../src/config.js';
import { DEFAULTS } from '../src/defaults.js';
import { text } from '../src/texts.js';
import { NotMyCallError } from '../src/types.js';
import { createRepo } from './git-repo.js';
import { removeFolder } from './remove-folder.js';

const fixture = (name: string) => join(import.meta.dirname, 'fixtures', 'config', name);
const read = (name: string) => readFileSync(fixture(name), 'utf8');

const HOUR = 60 * 60 * 1000;

function problems(content: string): string[] {
  try {
    parseConfig(content);
  } catch (error) {
    if (error instanceof NotMyCallError) return error.message.split('\n');
    throw error;
  }
  throw new Error('The config was valid.');
}

describe('parseConfig', () => {
  it('reads the example file and fills in every default it leaves out', () => {
    const config = parseConfig(read('example.yml'), fixture('example.yml'));

    expect(config).toEqual({
      ...DEFAULTS.config,
      people: {
        priya: {
          key: 'priya',
          name: 'Priya Patel',
          email: 'priya@example.com',
          roles: ['product'],
          slack: 'U012ABCDEF',
        },
        sam: { key: 'sam', roles: ['product'], slack: 'U078MNOPQR' },
        alex: { key: 'alex', roles: ['tech-lead'], slack: 'U045GHIJKL' },
      },
      areas: [
        { name: 'checkout', paths: ['app/checkout/**', 'app/models/order*.rb'], owner: 'priya' },
        { name: 'search', paths: ['app/search/**'], owner: 'sam' },
      ],
      roles: {
        product: ['scope', 'ux', 'copy', 'pricing'],
        'tech-lead': ['architecture', 'db-schema', 'dependencies', 'security'],
      },
      default: 'alex',
      notify: { via: 'local' },
      priorities: {
        ...DEFAULTS.config.priorities,
        blocking: { waitMs: 45_000 },
        urgent: { waitMs: 45_000 },
      },
      fallback: { mode: 'assume', afterMs: 24 * HOUR, neverAssume: ['security', 'pricing', 'db-schema'] },
      limits: { openPerDecider: 5, allowUrgent: true },
      source: fixture('example.yml'),
    });
  });

  it('reads which areas need a decision in ci, for every area or one at a time', () => {
    const config = parseConfig(
      [
        'people: { priya: {}, sam: {} }',
        'default: priya',
        'areas:',
        '  - { name: checkout, paths: ["app/checkout/**"], owner: priya, require_decision: true }',
        '  - { name: search, paths: ["app/search/**"], owner: sam }',
        'ci: { require_decisions: false }',
        '',
      ].join('\n'),
    );

    expect(config.areas).toEqual([
      { name: 'checkout', paths: ['app/checkout/**'], owner: 'priya', requireDecision: true },
      { name: 'search', paths: ['app/search/**'], owner: 'sam' },
    ]);
    expect(config.ci).toEqual({ requireDecisions: false });
    expect(parseConfig('people: { priya: {} }\ndefault: priya\n').ci).toBeUndefined();
  });

  it('reports every problem of a file at once, each with its location and fix', () => {
    const load = () => parseConfig(read('three-errors.yml'), fixture('three-errors.yml'));

    expect(load).toThrow(NotMyCallError);
    expect(problems(read('three-errors.yml'))).toEqual([
      'priorities.blocking.wait: 45 is not a duration. Use a number and a unit, such as 45s, 15m, 4h or 2d.',
      'limits.allow_urgent: expected true or false.',
      'areas[1].owner: unknown person "samm". Did you mean "sam"?',
    ]);
    expect(load).toThrow(
      expect.objectContaining({
        hint: `Fix these in ${fixture('three-errors.yml')}. It is read again on every call, so no restart is needed.`,
      }),
    );
  });

  const base = 'people:\n  priya: { role: product }\n  sam: {}\ndefault: priya\n';
  const slackTeam = 'people:\n  priya: { slack: U012ABCDEF }\ndefault: priya\n';

  it.each([
    ['an empty file', '', ['people: required. Add it.', 'default: required. Add it.']],
    ['a misspelled key', `${base}rols: { product: [scope] }\n`, ['rols: unknown key. Did you mean "roles"?']],
    [
      'an unknown key',
      `${base}color: blue\n`,
      ['color: unknown key. Remove it, or start it with x- to keep it for your own use.'],
    ],
    [
      'an unknown key of a person',
      base.replace('{}', '{ rol: product }'),
      ['people.sam.rol: unknown key. Did you mean "role"?'],
    ],
    [
      'a person key that is not a slug',
      'people: { Priya: {} }\ndefault: priya\n',
      [
        'people.Priya: "Priya" is not a person key. ' +
          'Use lower-case letters, digits, dashes and underscores, such as priya.',
        'default: unknown person "priya". Did you mean "Priya"?',
      ],
    ],
    [
      'an unknown default',
      'people: { priya: {} }\ndefault: bob\n',
      ['default: unknown person "bob". Add them under people.'],
    ],
    [
      'a default that lists several people',
      base.replace('default: priya', 'default: [priya, sam]'),
      ['default: expected one person key: whoever decides what nothing else claims.'],
    ],
    ['a version other than 1', `version: 2\n${base}`, ['version: expected one of 1.']],
    [
      'an area without paths',
      `${base}areas:\n  - { name: checkout, paths: [], owner: priya }\n`,
      ['areas[0].paths: expected at least one entry.'],
    ],
    [
      'two areas with one name',
      `${base}areas:\n` +
        '  - { name: checkout, paths: [a/**], owner: priya }\n' +
        '  - { name: checkout, paths: [b/**], owner: samm }\n',
      [
        'areas[1].owner: unknown person "samm". Did you mean "sam"?',
        'areas[1].name: the name "checkout" is already used by areas[0]. Give each area its own name.',
      ],
    ],
    [
      'a kind with capitals',
      `${base}roles: { product: [Scope] }\n`,
      ['roles.product[0]: "Scope" is not a kind. Use lower-case letters, digits and dashes, such as db-schema.'],
    ],
    [
      'a kind under two roles',
      `${base.replace('sam: {}', 'sam: { role: design }')}roles: { product: [scope, ux], design: [ux] }\n`,
      ['roles.design[0]: the kind "ux" already belongs to product. List each kind under one role only.'],
    ],
    [
      'a role nobody holds',
      `${base}roles: { legal: [licensing] }\n`,
      ['roles.legal: no person holds this role. Give it to someone with role or roles, or remove it.'],
    ],
    ['an unknown transport', `${base}notify: { via: email }\n`, ['notify.via: expected one of local, slack.']],
    [
      'a duration without a unit',
      `${base}fallback: { after: 24 }\n`,
      ['fallback.after: 24 is not a duration. Use a number and a unit, such as 45s, 15m, 4h or 2d.'],
    ],
    [
      'an unknown priority',
      `${base}priorities: { high: { wait: 10s } }\n`,
      ['priorities.high: unknown key. Remove it, or start it with x- to keep it for your own use.'],
    ],
    [
      'a decisions directory outside the repo',
      `${base}decisions_dir: ../decisions\n`,
      ['decisions_dir: "../decisions" is outside the repo. Use a relative path inside it, such as decisions.'],
    ],
    ['people as a list', 'people: [priya]\ndefault: priya\n', ['people: expected a map of keys and values.']],
    [
      'paths as text',
      `${base}areas:\n  - { name: checkout, paths: app/**, owner: priya }\n`,
      ['areas[0].paths: expected a list.'],
    ],
  ])('refuses %s', (_, content, expected) => {
    expect(problems(content)).toEqual(expected);
  });

  it.each([
    ['settings', 'settings: { sync: { throttle: 30s } }'],
    ['policies[0].priority_min', 'policies: [{ match: { kind: security }, priority_min: blocking }]'],
    ['templates', 'templates: { texts: texts.yml }'],
    ['hooks', 'hooks: { decided: [./notify.sh] }'],
    ['notify.run', 'notify: { run: [./deliver.sh] }'],
    ['notify.via', 'notify: { via: command }'],
    ['priorities.aliases', 'priorities: { aliases: { low: fyi } }'],
    ['extends', 'extends: [../org.yml]'],
  ])('refuses %s, which is reserved for a later version', (key, line) => {
    expect(problems(`${base}${line}\n`)).toEqual([
      `${key}: reserved for a later version. Remove it.`,
    ]);
  });

  it('accepts Slack with a channel and a member id for every person', () => {
    expect(parseConfig(read('slack.yml'))).toEqual({
      ...parseConfig(read('example.yml')),
      notify: { via: 'slack', slack: { channel: 'C0123456789' } },
    });
  });

  it('names each person without a Slack member id when notify.via is slack', () => {
    const team = 'people:\n  priya: { slack: U012ABCDEF }\n  sam: {}\n  alex: {}\ndefault: priya\n';

    expect(problems(`${team}notify: { via: slack, slack: { channel: C0123456789 } }\n`)).toEqual([
      'people.sam.slack: required when notify.via is slack. Add their Slack member ID, such as U012ABCDEF.',
      'people.alex.slack: required when notify.via is slack. Add their Slack member ID, such as U012ABCDEF.',
    ]);
  });

  it.each([
    ['without a slack block', 'notify: { via: slack }'],
    ['with a slack block that has no channel', 'notify: { via: slack, slack: {} }'],
  ])('requires a channel id when notify.via is slack, %s', (_, line) => {
    expect(problems(`${slackTeam}${line}\n`)).toEqual([
      'notify.slack.channel: required when notify.via is slack. Add the channel ID, such as C0123456789.',
    ]);
  });

  it.each(['#agent-decisions', 'agent-decisions', 'c0123456789'])(
    'refuses the channel %j, which is not an id',
    (channel) => {
      expect(problems(`${slackTeam}notify: { via: slack, slack: { channel: '${channel}' } }\n`)).toEqual([
        `notify.slack.channel: ${JSON.stringify(channel)} is not a channel ID. ` +
          'Copy the ID from the channel details in Slack, such as C0123456789.',
      ]);
    },
  );

  const priya = 'people:\n  priya: {}\ndefault: priya\n';

  it('reads whether ci requires answers to be in their documents', () => {
    expect(parseConfig(`${priya}ci: { require_documented: true }\n`).ci).toEqual({ requireDocumented: true });
  });

  it('reads the globs of ADRs and specs, and leaves sources out unless the file names some', () => {
    const { sources } = parseConfig(`${priya}sources:\n  adrs: ['docs\\adr\\*.md']\n`);

    expect(sources).toEqual({ adrs: ['docs/adr/*.md'], specs: [] });
    expect(parseConfig(priya)).not.toHaveProperty('sources');
  });

  it.each(['../specs/*.md', '/etc/*.md', 'C:\\specs\\*.md', 'docs/../../specs/*.md', '!docs/*.md'])(
    'refuses the source %j, which is no glob inside the repo',
    (glob) => {
      expect(problems(`${priya}sources:\n  specs: ['${glob}']\n`)).toEqual([
        `sources.specs[0]: ${text('config.invalid_source', { value: JSON.stringify(glob) })}`,
      ]);
    },
  );

  it('reads fyi notes that write no decision file, and leaves the setting out unless the file gives it', () => {
    const notes = parseConfig(`${priya}priorities:\n  fyi: { file: false }\n`);

    expect(notes.priorities.fyi).toEqual({ waitMs: 0, file: false });
    expect(notes.priorities['can-wait']).not.toHaveProperty('file');
    expect(parseConfig(priya).priorities).toEqual(DEFAULTS.config.priorities);
  });

  it.each(['can-wait', 'blocking', 'urgent'])('refuses file under priority %s, saying only fyi has it', (name) => {
    expect(problems(`${priya}priorities:\n  ${name}: { file: false }\n`)).toEqual([
      `priorities.${name}.file: only fyi questions can go without a decision file, ` +
        'because every other priority waits on someone. Move it under priorities.fyi.',
    ]);
  });

  it.each(['/srv/decisions', 'C:\\decisions', 'D:decisions', '\\\\server\\share', '..\\decisions', 'a/../../b'])(
    'refuses the decisions directory %s, which is not inside the repo on every system',
    (dir) => {
      expect(problems(`${base}decisions_dir: '${dir}'\n`)).toEqual([
        `decisions_dir: ${JSON.stringify(dir)} is outside the repo. Use a relative path inside it, such as decisions.`,
      ]);
    },
  );

  it('reads a decisions directory written with a slash at its end like the same one without', () => {
    expect(parseConfig(`${base}decisions_dir: docs/decisions/\n`).decisionsDir).toBe('docs/decisions');
  });

  it('reads a decisions directory written with backslashes in POSIX form', () => {
    expect(parseConfig(`${base}decisions_dir: .\\docs\\decisions\n`).decisionsDir).toBe('docs/decisions');
  });

  it('reads a file with Windows line endings like the same file with Unix ones', () => {
    expect(parseConfig(read('example.yml').replaceAll('\n', '\r\n'))).toEqual(parseConfig(read('example.yml')));
  });

  it('reports a YAML syntax error with its line and column', () => {
    expect(problems('people:\n  priya: {}\npeople:\n  sam: {}\ndefault: priya\n')).toEqual([
      'line 3, column 1: Map keys must be unique. Fix the YAML there.',
    ]);
  });

  it('accepts keys that start with x- anywhere and reads the file as if they were absent', () => {
    const withTeamKeys = read('example.yml')
      .replace('version: 1', 'version: 1\nx-team: checkout-squad')
      .replace('people:\n', 'people:\n  x-note: everyone is in Warsaw\n')
      .replace('    role: tech-lead\n', '    role: tech-lead\n    x-pager: "+48 000 000 000"\n')
      .replace('    owner: sam\n', '    owner: sam\n    x-board: SEARCH\n')
      .replace('\nroles:', '\nroles:\n  x-owner-of-this-list: alex')
      .replace('  blocking: {', '  x-default-for-bots: fyi\n  blocking: { x-why: on call,')
      .replace('  after: 24h', '  after: 24h\n  x-reviewed: 2026-12-01')
      .replace('  allow_urgent: true', '  allow_urgent: true\n  x-cap-note: [raised, in, 2026]');

    expect(withTeamKeys.match(/x-/g)).toHaveLength(9);
    expect(parseConfig(withTeamKeys)).toEqual(parseConfig(read('example.yml')));
  });
});

describe('a hostile file', () => {
  const team = 'people: { priya: {} }\ndefault: priya\n';

  it('refuses a glob with more than four wildcards, in an area and in a policy, before it is ever matched', () => {
    const slow = `${'*a'.repeat(12)}b`;
    const refusal = `"${slow}" has more than 4 wildcards`;

    expect(() => parseConfig(`${team}areas: [{ name: web, owner: priya, paths: ["${slow}"] }]\n`)).toThrow(refusal);
    expect(() => parseConfig(`${team}policies: [{ match: { paths: ["${slow}"] } }]\n`)).toThrow(refusal);
    const usual = `${team}areas: [{ name: web, owner: priya, paths: ["**/web/**/*.test.*"] }]\n`;
    expect(parseConfig(usual).areas[0]?.paths).toEqual(['**/web/**/*.test.*']);
  });

  it('explains YAML aliases that would grow without end', () => {
    const levels = [...Array(9).keys()].map((n) => `x-${n + 1}: &a${n + 1} [${Array(9).fill(`*a${n}`).join(', ')}]\n`);

    const load = () => parseConfig(`x-0: &a0 [a]\n${levels.join('')}${team}`);

    expect(load).toThrow(new NotMyCallError(text('config.yaml_aliases')));
  });
});

describe('agents', () => {
  const team = 'people:\n  priya: { role: product }\n  alex: {}\nroles: { product: [scope] }\ndefault: priya\n';
  const withAgent = (fields: string) => `${team}agents:\n  pm: { owner: priya, roles: [product], ${fields} }\n`;
  const peopleOnly = 'limits: { people_only: [security] }\n';

  it('accepts agents that answer for a role under an owner', () => {
    const config = parseConfig(read('ai-company.yml'));

    expect(config.agents).toEqual({
      cto: {
        key: 'cto',
        name: 'CTO agent',
        owner: 'alex',
        roles: ['tech-lead'],
        confirm: true,
        confidenceMin: 0.7,
        maxPriority: 'blocking',
        answerWithinMs: 10 * 60 * 1000,
        timeoutMs: 40_000,
        maxOpen: 3,
        maxPerDay: 50,
      },
      pm: {
        key: 'pm',
        name: 'Product agent',
        owner: 'priya',
        roles: ['product'],
        confirm: true,
        confidenceMin: 0.7,
        maxPriority: 'can-wait',
        answerWithinMs: HOUR / 2,
        timeoutMs: 40_000,
        maxOpen: 3,
        maxPerDay: 50,
      },
      release: {
        key: 'release',
        owner: 'alex',
        run: ['node', 'tools/release-agent.mjs'],
        roles: ['release'],
        confirm: true,
        confidenceMin: 0.7,
        maxPriority: 'blocking',
        answerWithinMs: 10 * 60 * 1000,
        timeoutMs: 30_000,
        maxOpen: 3,
        maxPerDay: 50,
      },
      support: {
        key: 'support',
        owner: 'priya',
        run: ['node', 'tools/support-agent.mjs'],
        roles: ['support'],
        confirm: false,
        confidenceMin: 0.9,
        maxPriority: 'can-wait',
        answerWithinMs: 10 * 60 * 1000,
        timeoutMs: 40_000,
        maxOpen: 2,
        maxPerDay: 20,
      },
    });
  });

  it('reports every problem of an agents section in one run, each with its location', () => {
    expect(problems(read('agents-seven-errors.yml'))).toEqual([
      'agents.pm.owner: required. Add it.',
      'policies[0].priority_min: reserved for a later version. Remove it.',
      'agents.cto: the key "cto" is also under people. Give the agent a key of its own.',
      'agents.helper.owner: "pm" is an agent decider. Name a person here.',
      'agents.release.answer_within: a command answers inside the call, so it has a timeout instead. Use timeout.',
      'agents.support.timeout: only a command has a timeout. Add run, or use answer_within.',
      'roles.legal: no person holds this role. Give it to someone with role or roles, or remove it.',
    ]);
  });

  it.each([
    [
      'a role that roles does not list',
      `${team}agents:\n  pm: { owner: priya, roles: [prodcut] }\n`,
      ['agents.pm.roles[0]: unknown role "prodcut". Did you mean "product"?'],
    ],
    [
      'a role in a file without roles',
      'people: { priya: {} }\ndefault: priya\nagents:\n  pm: { owner: priya, roles: [product] }\n',
      ['agents.pm.roles[0]: unknown role "product". Add it under roles with the kinds it decides.'],
    ],
    [
      'no role',
      `${team}agents:\n  pm: { owner: priya, roles: [] }\n`,
      ['agents.pm.roles: expected at least one entry.'],
    ],
    [
      'an agent as the default',
      withAgent('').replace('default: priya', 'default: pm'),
      ['default: "pm" is an agent decider. Name a person here.'],
    ],
    [
      'a timeout without a command',
      withAgent('timeout: 30s'),
      ['agents.pm.timeout: only a command has a timeout. Add run, or use answer_within.'],
    ],
    [
      'answer_within with a command',
      withAgent('run: [./pm.sh], answer_within: 5m'),
      ['agents.pm.answer_within: a command answers inside the call, so it has a timeout instead. Use timeout.'],
    ],
    [
      'a confidence above 1',
      withAgent('confidence_min: 70'),
      ['agents.pm.confidence_min: 70 is not a confidence. Use a number from 0 to 1, such as 0.7.'],
    ],
    [
      'an a2a key',
      withAgent('a2a: { card: "https://agents.example.com/card.json" }'),
      ['agents.pm.a2a: unknown key. Remove it, or start it with x- to keep it for your own use.'],
    ],
    [
      'an unknown priority',
      withAgent('max_priority: high'),
      ['agents.pm.max_priority: expected one of fyi, can-wait, blocking, urgent.'],
    ],
    ['a cap of zero', withAgent('max_per_day: 0'), ['agents.pm.max_per_day: 0 is not a whole number of at least 1.']],
  ])('refuses %s', (_, content, expected) => {
    expect(problems(content)).toEqual(expected);
  });

  it('refuses an agent keyed agent, the asker of every question that names none', () => {
    expect(problems(`${team}agents:\n  agent: { owner: priya, roles: [product] }\n`)).toEqual([
      'agents.agent: the key "agent" names the asker of every question that does not say who asked. ' +
        'Give the agent another key.',
    ]);
  });

  it('keeps the kinds limits.people_only lists for people, or those of fallback.never_assume without it', () => {
    const config = parseConfig(`${team}fallback: { never_assume: [pricing] }\nlimits: { people_only: [security] }\n`);

    expect(config.limits).toEqual({ openPerDecider: 5, allowUrgent: true, peopleOnly: ['security'] });
    expect(peopleOnlyKinds(config)).toEqual(['security']);
    expect(peopleOnlyKinds(parseConfig(`${team}fallback: { never_assume: [pricing] }\n`))).toEqual(['pricing']);
  });

  it('warns when agents may answer every kind', () => {
    expect(configWarnings(parseConfig(withAgent('')))).toEqual([
      'agents: any kind can reach an agent decider. ' +
        'List the kinds only people decide, such as security, in limits.people_only.',
    ]);
    expect(configWarnings(parseConfig(`${withAgent('')}${peopleOnly}`))).toEqual([]);
    expect(configWarnings(parseConfig(`${withAgent('')}fallback: { never_assume: [security] }\n`))).toEqual([]);
    expect(configWarnings(parseConfig(read('ai-company.yml')))).toEqual([]);
  });

  it('keeps an area for people with a people_only policy', () => {
    const config = parseConfig(read('ai-company.yml'));

    expect(config.policies).toEqual([
      { match: { area: 'billing' }, peopleOnly: true },
      { match: { kind: 'refunds', paths: ['app/billing/refunds/**'] }, peopleOnly: true },
    ]);
    expect(parseConfig(team).policies).toEqual([]);
  });
});

describe('parseDuration', () => {
  it.each([
    ['45s', 45_000],
    ['15m', 15 * 60_000],
    ['4h', 4 * HOUR],
    ['2d', 48 * HOUR],
    ['0s', 0],
  ])('reads %s as %i milliseconds', (value, ms) => {
    expect(parseDuration(value)).toBe(ms);
  });

  it.each(['45', '1.5h', '4 h', '2w', 'never', ''])('refuses %j and shows the form it takes', (value) => {
    expect(() => parseDuration(value)).toThrow(
      new NotMyCallError(
        `${JSON.stringify(value)} is not a duration. Use a number and a unit, such as 45s, 15m, 4h or 2d.`,
      ),
    );
  });
});

describe('findConfigFile', () => {
  let root: string;
  const write = (file: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), 'people: { priya: {} }\ndefault: priya\n');
  };

  afterEach(() => removeFolder(root));

  function setUp(...dirs: string[]) {
    root = mkdtempSync(join(tmpdir(), 'notmycall-config-'));
    for (const dir of dirs) mkdirSync(join(root, dir), { recursive: true });
  }

  it('finds the file at the repo root from a subdirectory', async () => {
    setUp('repo/.git', 'repo/app/checkout');
    write('repo/NOTMYCALL.yml');

    expect(await findConfigFile(join(root, 'repo/app/checkout'))).toBe(join(root, 'repo/NOTMYCALL.yml'));
  });

  it.each([
    'NOTMYCALL.yaml',
    '.github/NOTMYCALL.yml',
    '.github/NOTMYCALL.yaml',
    'docs/NOTMYCALL.yml',
    'docs/NOTMYCALL.yaml',
  ])('finds %s', async (file) => {
    setUp('repo/.git');
    write(`repo/${file}`);

    expect(await findConfigFile(join(root, 'repo'))).toBe(join(root, 'repo', file));
  });

  it('prefers the root of a directory, then .github, then docs', async () => {
    setUp('repo/.git');
    write('repo/docs/NOTMYCALL.yml');
    write('repo/.github/NOTMYCALL.yml');

    expect(await findConfigFile(join(root, 'repo'))).toBe(join(root, 'repo/.github/NOTMYCALL.yml'));
  });

  it('stops at the git root', async () => {
    setUp('repo/.git');
    write('NOTMYCALL.yml');

    expect(await findConfigFile(join(root, 'repo'))).toBeUndefined();
  });

  it('looks only in the working directory outside git', async () => {
    setUp('project/src');
    write('project/NOTMYCALL.yml');

    expect(await findConfigFile(join(root, 'project/src'))).toBeUndefined();
    expect(await findConfigFile(join(root, 'project'))).toBe(join(root, 'project/NOTMYCALL.yml'));
  });
});

describe('soloConfig', () => {
  it.each([
    ['Priya Patel', 'priya-patel'],
    ['  José Núñez ', 'jose-nunez'],
    ["Alex O'Brien-Smith", 'alex-o-brien-smith'],
    ['X Wang', 'xwang'],
  ])('keys %j as %s', (name, key) => {
    expect(Object.keys(soloConfig(name).people)).toEqual([key]);
  });

  it.each([undefined, '', '李雷'])('keys the person me when git gives %j', (name) => {
    const config = soloConfig(name);

    expect(config.default).toBe('me');
    expect(config.people.me?.name).toBe(name || undefined);
  });
});

describe('loadConfig', () => {
  let repo: ReturnType<typeof createRepo>;
  let dir: string;

  beforeEach(() => {
    repo = createRepo();
    dir = repo.git('rev-parse', '--show-toplevel').trim();
    // The git config of this machine, and the GIT_DIR that git exports to hooks and rebase --exec, would
    // otherwise decide the name that solo mode reads.
    for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) vi.stubEnv(name, undefined);
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, 'no-global-config'));
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    repo.remove();
  });

  it('falls back to solo mode for the person in git config user.name', async () => {
    repo.git('config', 'user.name', 'Priya Patel');

    expect(await loadConfig(dir)).toEqual(soloConfig('Priya Patel'));
  });
});

describe('whoAmI', () => {
  const team = parseConfig(read('example.yml'));

  it('acts for the person named by NOTMYCALL_USER first', () => {
    expect(whoAmI(team, { NOTMYCALL_USER: 'sam' }, 'priya@example.com').key).toBe('sam');
  });

  it('refuses a NOTMYCALL_USER who is not in the file', () => {
    expect(() => whoAmI(team, { NOTMYCALL_USER: 'olga' }, undefined)).toThrow(
      new NotMyCallError('NOTMYCALL_USER is "olga", but no person has that key. Set it to one of priya, sam, alex.'),
    );
  });

  it('acts for the person whose email matches git config user.email', () => {
    expect(whoAmI(team, {}, 'Priya@Example.com').key).toBe('priya');
  });

  it('asks for --as when several people are listed and none matches', () => {
    expect(() => whoAmI(team, {}, 'someone@example.com')).toThrow(
      new NotMyCallError(
        'Several people are listed and none has your git email. Pass --as with your person key, or set NOTMYCALL_USER.',
      ),
    );
  });
});
