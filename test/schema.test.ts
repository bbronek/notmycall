import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { parseDecision, renderDecision } from '../src/decisions.js';
import { createServer } from '../src/mcp.js';
import { buildSchemas, decisionSchema } from '../src/schema.js';
import type { Decision } from '../src/types.js';
import { fakeClock, isolateFromGit } from './engine/repo.js';
import { serverRepo } from './mcp/server.js';

isolateFromGit();

type Node = Record<string, unknown>;

const MODIFIED = new Date('2027-01-12T10:30:00Z');

const fixture = (...path: string[]) =>
  readFileSync(join(import.meta.dirname, 'fixtures', 'decisions', ...path), 'utf8');

const frontmatter = (markdown: string): unknown => parse(markdown.split('---\n')[1] ?? '');

const EVERY_FIELD: Decision = {
  id: '2027-01-12-guest-checkout',
  status: 'superseded',
  title: 'guest checkout',
  question: 'Should guests be able to check out without an account?',
  decision: 'Email only, with an account offered after payment.',
  options: ['Yes, email only', 'No, account required'],
  chosen: 0,
  customAnswer: true,
  assumed: 1,
  overturned: true,
  timedOut: false,
  followUp: 'done',
  awaiting: 'priya',
  context: 'Checkout drops 18% of first-time buyers at the sign-up step.',
  note: 'Offer the account on the receipt page.',
  kind: 'scope',
  areas: ['checkout'],
  paths: ['app/checkout/cart.rb'],
  origin: 'docs/specs/checkout.md#guests',
  documented: true,
  priority: 'blocking',
  decidedBy: 'cto',
  via: 'agent-decider',
  accountable: 'priya',
  assumedBy: 'cto',
  reason: 'Guests who must sign up first leave the checkout.',
  confidence: 0.85,
  model: 'frontier-model-2',
  evidence: 'https://example.slack.com/archives/C0123/p1768213450000100',
  askedBy: 'dev-1',
  askedAt: '2027-01-12T10:09:41.000Z',
  decidedAt: '2027-01-12T10:24:10.000Z',
  reviewAfter: '2027-07-01',
  supersedes: '2026-11-03-guest-checkout',
  supersededBy: '2027-02-01-guest-checkout',
};

function objectsIn(node: unknown): Node[] {
  if (typeof node !== 'object' || node === null) return [];
  const children = Object.values(node).flatMap(objectsIn);
  return 'type' in node && node.type === 'object' ? [node as Node, ...children] : children;
}

describe('buildSchemas', () => {
  it('matches the committed JSON Schemas to the ones the code generates', async () => {
    for (const [file, schema] of Object.entries(buildSchemas())) {
      await expect(`${JSON.stringify(schema, null, 2)}\n`).toMatchFileSnapshot(`../schema/${file}`);
    }
  });

  it('lets keys that start with x- onto every map of the config', () => {
    const maps = objectsIn(buildSchemas()['notmycall.v1.json']);

    expect(maps.length).toBeGreaterThan(10);
    for (const map of maps) {
      expect(map.patternProperties).toEqual({ '^x-': {} });
      const names = map.propertyNames as Node | undefined;
      if (names?.anyOf !== undefined) expect(names.anyOf).toContainEqual({ pattern: '^x-' });
      else expect(names?.pattern).toBeUndefined();
    }
  });

  it('describes every frontmatter key a decision file can hold, and leaves room for keys of later releases', () => {
    const decision = buildSchemas()['decision.v1.json']!.$defs?.decision as Node;
    const written = frontmatter(renderDecision(EVERY_FIELD)) as Node;

    expect(Object.keys(decision.properties as Node)).toEqual(Object.keys(written));
    expect(decision.additionalProperties).toEqual({});
  });

  it('accepts the frontmatter of the decision files the tool writes and the ones a person writes', () => {
    const retries = fixture('2027-03-02-webhook-retries.md');
    const rewritten = renderDecision(parseDecision(retries, 'decisions/retries.md', MODIFIED)!);
    const written = [renderDecision(EVERY_FIELD), retries, rewritten, fixture('2027-01-12-guest-checkout.md')];
    const byHand = [
      { question: 'Which queue?', decision: 'SQS' },
      { question: 'Ship it?', decision: 'Yes', decided_at: '2027-01-12' },
    ];

    for (const markdown of written) expect(decisionSchema.safeParse(frontmatter(markdown)).error).toBeUndefined();
    for (const fields of byHand) expect(decisionSchema.safeParse(fields).error).toBeUndefined();
  });

  it('accepts the yearly archive that compact writes', () => {
    const withoutId = { archive: 2027, decisions: [{ question: 'Ship it?', decision: 'Yes' }] };

    expect(decisionSchema.safeParse(frontmatter(fixture('archive', '2027.md'))).error).toBeUndefined();
    expect(decisionSchema.safeParse(withoutId).success).toBe(false);
  });

  it('refuses a known field of the wrong type', () => {
    const valid = { question: 'Ship it?', decision: 'Yes' };
    const wrong = [
      { status: 'maybe' },
      { via: 'pigeon' },
      { chosen_option: 0 },
      { overturned: 'yes' },
      { decided_at: 'yesterday' },
      { paths: 'app/checkout/cart.rb' },
      { supersedes: 'Guest Checkout' },
      { decision: undefined },
    ];

    for (const fields of wrong) expect(decisionSchema.safeParse({ ...valid, ...fields }).success).toBe(false);
  });

  it('describes the input of each of the six tools as the server lists it when the config names sources', async () => {
    const repo = serverRepo('people:\n  priya: {}\ndefault: priya\nsources:\n  specs: [specs/*.md]\n');
    const { now, sleep } = fakeClock('2027-01-12T10:00:00Z');
    const server = await createServer({ cwd: repo.root, now, sleep });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverSide);
      await client.connect(clientSide);
      const { tools } = await client.listTools();
      const listed = tools.map(({ name, inputSchema: { $schema, ...input } }) => [name, input]);

      expect(listed).toHaveLength(6);
      expect(buildSchemas()['tools.v1.json']!.$defs).toEqual(Object.fromEntries(listed));
    } finally {
      await client.close();
      repo.remove();
    }
  });
});
