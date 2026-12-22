import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { parseConfig } from '../src/config.js';
import { parseDecision } from '../src/decisions.js';
import { DEFAULTS } from '../src/defaults.js';
import { createServer } from '../src/mcp.js';
import { resolveRoute } from '../src/routing.js';
import { buildSchemas } from '../src/schema.js';
import { text, TEXTS } from '../src/texts.js';
import { NotMyCallError } from '../src/types.js';
import { fakeClock, isolateFromGit } from './engine/repo.js';
import { resultOf, serverRepo } from './mcp/server.js';

isolateFromGit();

const ROOT = resolve(import.meta.dirname, '..');
const protocol = readFileSync(join(ROOT, 'PROTOCOL.md'), 'utf8').replaceAll('\r\n', '\n');
const MODIFIED = new Date('2026-02-01T09:00:00Z');

function examples(lang: string): string[] {
  return [...protocol.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)]
    .filter(([, found]) => found === lang)
    .map(([, , body]) => body!);
}

function section(heading: string): string {
  const start = protocol.indexOf(`\n${heading}\n`);
  if (start === -1) throw new Error(`PROTOCOL.md has no heading "${heading}"`);
  const level = heading.split(' ')[0]!;
  const end = protocol.slice(start + heading.length + 2).search(new RegExp(`^#{1,${level.length}} `, 'm'));
  return protocol.slice(start, end === -1 ? undefined : start + heading.length + 2 + end);
}

function refusal(content: string): string | undefined {
  try {
    parseConfig(content);
    return undefined;
  } catch (error) {
    if (error instanceof NotMyCallError) return error.message;
    throw error;
  }
}

function withKey(segments: string[]): string {
  const file: Record<string, unknown> = { people: { priya: {} }, default: 'priya' };
  let parent = file;
  for (const segment of segments.slice(0, -1)) {
    parent[segment] ??= {};
    parent = parent[segment] as Record<string, unknown>;
  }
  parent[segments.at(-1)!] = 'on';
  return stringify(file);
}

describe('PROTOCOL.md', () => {
  const ajv = new Ajv2020({ allErrors: true, formats: { date: true, 'date-time': true } });
  const schemas = buildSchemas();
  for (const schema of Object.values(schemas)) ajv.addSchema(schema);
  const validator = (file: string) => ajv.getSchema(schemas[file]!.$id!)!;

  it('parses every example in the protocol', () => {
    const configs = examples('yaml');
    const decisions = examples('markdown');

    expect(configs.length + decisions.length).toBeGreaterThan(0);
    for (const config of configs) {
      expect(refusal(config)).toBeUndefined();
      expect(validator('notmycall.v1.json')(parse(config))).toBe(true);
    }
    for (const markdown of decisions) {
      expect(parseDecision(markdown, 'decisions/example.md', MODIFIED)).toBeDefined();
      expect(validator('decision.v1.json')(parse(markdown.split('---\n')[1]!))).toBe(true);
    }
  });

  it('refuses every reserved key it lists', () => {
    const reserved = [...section('### Reserved keys').matchAll(/^- `([^`]+)`$/gm)].map(([, key]) => key!);
    expect(reserved.length).toBeGreaterThan(0);
    for (const key of reserved) {
      const segments = key.split('.').map((segment) => (segment === '<key>' ? 'priya' : segment));
      expect(refusal(withKey(segments))).toBe(`${segments.join('.')}: ${text('config.later')}`);
    }
  });

  it('gives each routing rule the sentence the tool says', () => {
    const spans = [...section('### Why').matchAll(/`([^`\n]+)`/g)].map(([, span]) => span!);
    const sentences = spans.filter((span) => span.includes(' '));
    const routeTexts = Object.entries(TEXTS).filter(([key]) => key.startsWith('route.'));

    expect(sentences.sort()).toEqual(routeTexts.map(([, sentence]) => sentence).sort());
  });

  it('routes the example file as the example routes say', () => {
    const config = parseConfig(examples('yaml')[0]!);
    const rows = section('### Example routes').matchAll(/^\| (none|`[^`]+`) \| (none|`[^`]+`) \| (\w+) \| (.+) \|$/gm);
    const given = (cell: string) => (cell === 'none' ? undefined : cell.slice(1, -1));
    const routes = [...rows].map(([, paths, kind, decider, because]) => {
      const query = { kind: given(kind!), paths: given(paths!)?.split(' ') };
      const route = resolveRoute(config, query);
      return { expected: [decider, because], routed: [route.decider.key, route.because] };
    });

    expect(routes.length).toBeGreaterThan(0);
    for (const { expected, routed } of routes) expect(routed).toEqual(expected);
  });

  it('answers the example calls with the example results', async () => {
    const config = parse(examples('yaml')[0]!) as Record<string, unknown>;
    const repo = serverRepo(stringify({ ...config, notify: { via: 'local' } }));
    const { now, sleep } = fakeClock('2026-11-24T10:09:41Z');
    const client = new Client({ name: 'protocol-test', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const blocks = examples('json').map((block) => JSON.parse(block) as Record<string, unknown>);
    const calls = blocks.flatMap((call, index) => ('arguments' in call ? [{ call, result: blocks[index + 1] }] : []));
    try {
      await (await createServer({ cwd: repo.root, now, sleep })).connect(serverSide);
      await client.connect(clientSide);
      expect(calls.length).toBeGreaterThan(0);
      for (const { call, result } of calls) {
        const { name, arguments: input } = call as { name: string; arguments: Record<string, unknown> };
        expect(ajv.validate(`${schemas['tools.v1.json']!.$id}#/$defs/${name}`, input), name).toBe(true);
        expect(resultOf(await client.callTool({ name, arguments: input })), name).toEqual(result);
      }
    } finally {
      await client.close();
      repo.remove();
    }
  });

  it('lists the stop words that ids leave out', () => {
    const listed = /drop these stop words: ([a-z, ]+)\./.exec(section('### Ids'))?.[1]?.split(', ');

    expect(listed).toEqual(DEFAULTS.search.stopWords);
  });
});
