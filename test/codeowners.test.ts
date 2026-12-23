import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCodeowners, toConfig } from '../src/codeowners.js';
import { parseConfig } from '../src/config.js';
import { resolveRoute } from '../src/routing.js';
import { text } from '../src/texts.js';

const fixtures = join(import.meta.dirname, 'fixtures', 'codeowners');
const fixture = readFileSync(join(fixtures, 'CODEOWNERS'), 'utf8');
const expectedOwners: Record<string, string[]> = JSON.parse(readFileSync(join(fixtures, 'owners.json'), 'utf8'));

describe('parseCodeowners', () => {
  it('reads every rule of the fixture with its line number', () => {
    const rules = parseCodeowners(fixture);
    expect(rules).toHaveLength(12);
    expect(rules[0]).toMatchObject({ line: 2, pattern: '*', owners: ['@priya', '@jordan'] });
    expect(rules.at(-1)).toMatchObject({ line: 14, pattern: '/apps/legacy', owners: [] });
  });

  it('keeps an escaped # as part of the pattern', () => {
    expect(parseCodeowners('\\#drafts/ @sam')).toEqual([
      { line: 1, pattern: '\\#drafts/', owners: ['@sam'], globs: ['**/#drafts/**'] },
    ]);
  });

  it('reads a file with CRLF line endings', () => {
    expect(parseCodeowners('*\t@priya\r\n/docs/ @sam\r\n').map(({ line, owners }) => ({ line, owners }))).toEqual([
      { line: 1, owners: ['@priya'] },
      { line: 2, owners: ['@sam'] },
    ]);
  });

  it('skips a negated pattern, which GitHub does not support', () => {
    expect(parseCodeowners('!*.ts @sam\n*.md @priya')).toEqual([expect.objectContaining({ pattern: '*.md' })]);
  });

  it.each([
    ['/docs/', ['docs/**']],
    ['*.js', ['**/*.js']],
    ['apps/', ['**/apps/**']],
    ['docs', ['**/docs', '**/docs/**']],
    ['docs/*', ['docs/*']],
    ['/apps/github', ['apps/github', 'apps/github/**']],
    ['**/logs', ['**/logs', '**/logs/**']],
    ['*', ['**/*']],
    ['**', ['**']],
  ])('converts %s to globs', (pattern, globs) => {
    expect(parseCodeowners(`${pattern} @sam`)[0]?.globs).toEqual(globs);
  });
});

describe('toConfig', () => {
  it('writes each owner as a person and each rule as an area, with comments for what it cannot say', () => {
    const rules = parseCodeowners(
      ['* @priya @jordan @sam', '*.sql data@example.com', '/docs/ @acme/docs-team', '/apps/legacy'].join('\n'),
    );
    expect(toConfig(rules, 'Alex Kim')).toBe(
      [
        `# ${text('init.config_intro')}`,
        'version: 1',
        '',
        'people:',
        '  priya: { github: priya }',
        '  jordan: { github: jordan }',
        '  sam: { github: sam }',
        '  data: { email: data@example.com }',
        '  acme-docs-team: { github: acme/docs-team } # a team: split it into one key per person who decides',
        '',
        `# ${text('init.config_areas')}`,
        'areas:',
        '  - { name: "*", owner: priya, paths: [ "**/*" ] } # CODEOWNERS also names @jordan, @sam',
        '  - { name: "*.sql", owner: data, paths: [ "**/*.sql" ] }',
        '  - { name: /docs/, owner: acme-docs-team, paths: [ docs/** ] }',
        '  - { name: /apps/legacy, owner: priya, paths: [ apps/legacy, apps/legacy/** ] } ' +
          '# CODEOWNERS names no owner here, so the default decides',
        '',
        `# ${text('init.config_default')}`,
        'default: priya',
        '',
      ].join('\n'),
    );
  });

  it('writes a file that sends each fixture path to the first owner GitHub picks', () => {
    const keys: Record<string, string> = {
      '@acme/docs-team': 'acme-docs-team',
      '@sam': 'sam',
      '@priya': 'priya',
      '@oskar': 'oskar',
      '@jordan': 'jordan',
      'data@example.com': 'data',
    };
    const config = parseConfig(toConfig(parseCodeowners(fixture), 'Alex Kim'));
    for (const [path, owners] of Object.entries(expectedOwners)) {
      const decider = resolveRoute(config, { paths: [path] }).decider.key;
      expect([path, decider]).toEqual([path, keys[owners[0] ?? '@priya']]);
    }
  });

  it.each([
    ['paths case-sensitively', '* @priya\n/docs/ @sam', 'docs/guide.txt', 'Docs/guide.txt'],
    ['brackets literally', '* @priya\n/app/[locale]/ @sam', 'app/[locale]/page.tsx', 'app/l/page.tsx'],
  ])('writes globs that match %s, as GitHub does', (_, file, matching, other) => {
    const config = parseConfig(toConfig(parseCodeowners(file), undefined));
    expect(resolveRoute(config, { paths: [matching] }).decider.key).toBe('sam');
    expect(resolveRoute(config, { paths: [other] }).decider.key).toBe('priya');
  });

  it.each([
    ['no rule covers every file', '/docs/ @sam'],
    ['the last rule for every file names no owner', '* @sam\n*'],
  ])('makes the git user the default when %s', (_, file) => {
    const config = parseConfig(toConfig(parseCodeowners(file), 'Alex Kim'));
    expect(config.default).toBe('alex-kim');
    expect(config.people['alex-kim']?.name).toBe('Alex Kim');
  });

  it('gives an owner whose handle starts with x- a key that is not one of the keys a team keeps for itself', () => {
    const config = parseConfig(toConfig(parseCodeowners('* @x-ray\n/docs/ @sam'), undefined));
    expect(config.default).toBe('xray');
    expect(config.people.xray?.github).toBe('x-ray');
  });

  it('gives two owners whose handles read alike a key each', () => {
    const config = parseConfig(toConfig(parseCodeowners('* @sam\n/docs/ sam@example.com'), undefined));
    expect(config.areas.map(({ owner }) => owner)).toEqual(['sam', 'sam-2']);
    expect(config.people['sam-2']?.email).toBe('sam@example.com');
  });
});
