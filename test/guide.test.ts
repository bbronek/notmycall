import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { guideTopics, renderGuide, TOPICS } from '../src/guide.js';
import { createServer } from '../src/mcp.js';
import { TEXTS } from '../src/texts.js';
import { fakeClock, isolateFromGit } from './engine/repo.js';
import { serverRepo } from './mcp/server.js';
import { codeSpans, type KnownNames, knownNames, namesMissing } from './names-in-text.js';

isolateFromGit();

const ROOT = join(import.meta.dirname, '..');
const AGENT_FACING = ['explain.', 'guide.', 'prompt.', 'resource.', 'server.', 'tool.'];

describe('the guide', () => {
  let client: Client;
  let repo: ReturnType<typeof serverRepo>;
  let known: KnownNames;

  beforeAll(async () => {
    repo = serverRepo('people:\n  priya: {}\ndefault: priya\nsources:\n  specs: [specs/*.md]\n');
    const { now, sleep } = fakeClock('2027-01-12T10:00:00Z');
    const server = await createServer({ cwd: repo.root, now, sleep });
    client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    await client.connect(clientSide);
    known = await knownNames(client);
  });

  afterAll(async () => {
    await client.close();
    repo.remove();
  });

  it('names only commands, options, tools, tool inputs, config keys and resources that exist', () => {
    const forAgents = Object.entries(TEXTS).filter(([key]) => AGENT_FACING.some((prefix) => key.startsWith(prefix)));

    expect(forAgents.length).toBeGreaterThan(TOPICS.length * 2);
    for (const [key, text] of forAgents) {
      expect({ key, missing: namesMissing(text, known) }).toEqual({ key, missing: [] });
    }
  });

  it('points from the overview to every other topic, and names every tool in the tools topic', async () => {
    const [overview, ...rest] = guideTopics();
    const { tools } = await client.listTools();
    const spans = guideTopics('tools').flatMap(({ text }) => codeSpans(text));

    expect(overview!.topic).toBe('overview');
    expect(rest.map(({ topic }) => topic)).toEqual(TOPICS.slice(1));
    expect(overview!.text).toContain(`: ${TOPICS.slice(1).join(', ')}.`);
    for (const { name } of tools) expect(spans).toContain(name);
  });

  it('carries the whole guide in llms.txt, after its title and summary', () => {
    const llms = readFileSync(join(ROOT, 'llms.txt'), 'utf8').replaceAll('\r\n', '\n');
    const [title, summary, ...guide] = llms.split('\n\n');

    expect(title).toBe('# notmycall');
    expect(summary).toMatch(/^> \S/);
    expect(guide.join('\n\n')).toBe(`${renderGuide(guideTopics())}\n`);
  });

  it('shows in docs/setup.md every prompt and resource, and names only what exists', async () => {
    const setup = readFileSync(join(ROOT, 'docs', 'setup.md'), 'utf8').replaceAll('\r\n', '\n');
    const start = setup.indexOf('\n## Ask your agent\n');
    const section = setup.slice(start, setup.indexOf('\n## ', start + 1));
    const { prompts } = await client.listPrompts();
    const { resources } = await client.listResources();
    const spans = codeSpans(section);

    expect(start).toBeGreaterThan(-1);
    for (const { name } of prompts) expect(spans).toContain(name);
    for (const { uri } of resources) expect(spans).toContain(uri);
    expect(spans).toContain('notmycall guide');
    expect(namesMissing(section, known)).toEqual([]);
  });
});
