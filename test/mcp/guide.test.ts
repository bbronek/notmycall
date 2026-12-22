import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { guideTopics, renderGuide } from '../../src/guide.js';
import { createServer } from '../../src/mcp.js';
import { text } from '../../src/texts.js';
import { fakeClock, isolateFromGit } from '../engine/repo.js';
import { serverRepo } from './server.js';

isolateFromGit();

const team = `version: 1

people:
  priya: { name: Priya, role: product }
  sam: { name: Sam, role: tech-lead }
  alex: { name: Alex }

areas:
  - name: backend
    paths: ["app/api/**", "db/**"]
    owner: sam

roles:
  product: [scope, pricing]
  tech-lead: [architecture, dependencies]

default: sam
fallback: { mode: assume, after: 2d, never_assume: [pricing] }
`;

const explained = `This is what NOTMYCALL.yml says about who decides in this repo.

## People

- priya (Priya) holds the role product.
- sam (Sam) holds the role tech-lead.
- alex (Alex) holds no role.

## Areas

- backend (app/api/**, db/**): sam owns it.

## Roles

- product decides scope and pricing.
- tech-lead decides architecture and dependencies.

## When nothing claims a question

sam decides what nothing else claims.

## Priorities

- fyi: the call returns at once.
- can-wait: the call returns at once.
- blocking: the call waits 45 seconds for an answer.
- urgent: the call waits 45 seconds for an answer.

One person has at most 5 open can-wait questions at a time. When nobody answers a blocking or urgent question \
within 2 days, its recommendation becomes the answer, recorded as an assumption. Questions of kind pricing always \
wait for a person. Questions wait in the inbox, listed by \`notmycall inbox\`.`;

const said = (words: string) => [{ role: 'user', content: { type: 'text', text: words } }];

describe('the guide over MCP', () => {
  let repo: ReturnType<typeof serverRepo>;
  let client: Client | undefined;

  afterEach(async () => {
    await client?.close();
    repo.remove();
  });

  async function connect(config: string) {
    repo = serverRepo(config);
    const { now, sleep } = fakeClock('2027-01-12T10:00:00Z');
    const server = await createServer({ cwd: repo.root, now, sleep });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test-client', version: '1.0.0' });
    await server.connect(serverSide);
    await client.connect(clientSide);
    return client;
  }

  it('serves the guide as a resource, the same text the command prints', async () => {
    const mcp = await connect('people:\n  priya: {}\ndefault: priya\n');

    const { resources } = await mcp.listResources();
    expect(resources).toContainEqual({
      uri: 'notmycall://guide',
      name: 'guide',
      title: text('resource.guide_title'),
      description: text('resource.guide'),
      mimeType: 'text/markdown',
    });
    expect(await mcp.readResource({ uri: 'notmycall://guide' })).toEqual({
      contents: [{ uri: 'notmycall://guide', mimeType: 'text/markdown', text: renderGuide(guideTopics()) }],
    });
  });

  it("explains this repo's NOTMYCALL.yml in plain words as a resource", async () => {
    const mcp = await connect(team);

    const { resources } = await mcp.listResources();
    expect(resources).toContainEqual({
      uri: 'notmycall://config',
      name: 'config',
      title: text('resource.config_title'),
      description: text('resource.config'),
      mimeType: 'text/markdown',
    });
    expect(await mcp.readResource({ uri: 'notmycall://config' })).toEqual({
      contents: [{ uri: 'notmycall://config', mimeType: 'text/markdown', text: explained }],
    });
  });

  it('offers a prompt that adds a person or an area owner, and asks what they own when nobody said', async () => {
    const mcp = await connect('people:\n  priya: {}\ndefault: priya\n');

    const { prompts } = await mcp.listPrompts();
    expect(prompts.find(({ name }) => name === 'add_owner')).toEqual({
      name: 'add_owner',
      title: text('prompt.add_owner_title'),
      description: text('prompt.add_owner_description'),
      arguments: [
        { name: 'person', description: text('prompt.add_owner_person'), required: true },
        { name: 'owns', description: text('prompt.add_owner_owns'), required: false },
      ],
    });
    const owner = await mcp.getPrompt({ name: 'add_owner', arguments: { person: 'sam', owns: 'app/api/**' } });
    const asked = await mcp.getPrompt({ name: 'add_owner', arguments: { person: 'sam' } });
    const steps = text('prompt.add_owner_steps');
    expect(owner.messages).toEqual(said(`${text('prompt.add_owner', { person: 'sam', owns: 'app/api/**' })} ${steps}`));
    expect(asked.messages).toEqual(said(`${text('prompt.add_owner_ask', { person: 'sam' })} ${steps}`));
  });
});
