import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../../src/mcp.js';
import { text } from '../../src/texts.js';
import { fakeClock, isolateFromGit } from '../engine/repo.js';
import { resultOf, serverRepo } from './server.js';

isolateFromGit();

const TEAM = 'people:\n  priya: {}\ndefault: priya\n';
const SPEC = 'specs/001-returns/spec.md';
const ID = '2027-03-02-return-label';
const RETURNS = '# Returns\n\n- **FR-1** [NEEDS CLARIFICATION: who pays the return label?]\n- **FR-2** The refund window is TBD.\n';

describe('list_gaps', () => {
  let repo: ReturnType<typeof serverRepo>;
  let client: Client;

  afterEach(async () => {
    await client.close();
    repo.remove();
  });

  async function connect(config: string) {
    repo = serverRepo(config);
    repo.write(SPEC, RETURNS);
    const { now, sleep } = fakeClock('2027-03-02T10:00:00Z');
    client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await (await createServer({ cwd: repo.root, now, sleep })).connect(serverSide);
    await client.connect(clientSide);
  }

  const call = async (name: string, args: Record<string, unknown> = {}) =>
    resultOf(await client.callTool({ name, arguments: args }));

  it('is offered only when the config names specs or ADRs', async () => {
    await connect(TEAM);

    expect((await client.listTools()).tools.map(({ name }) => name)).not.toContain('list_gaps');
    expect(client.getInstructions()).toBe(text('server.instructions'));
  });

  it('comes with instructions about documents, within the 512 characters every client reads in full', async () => {
    await connect(`${TEAM}sources:\n  specs: ["specs/*/spec.md"]\n`);

    expect(client.getInstructions()).toBe(text('server.instructions_sources'));
    expect(client.getInstructions()!.length).toBeLessThanOrEqual(512);
    const { contents } = await client.readResource({ uri: 'notmycall://config' });
    expect(contents[0]).toMatchObject({ text: expect.stringContaining(text('explain.sources', { globs: 'specs/*/spec.md' })) });
  });

  it('follows a gap from the question to the answer that the spec does not say yet', async () => {
    await connect(`${TEAM}sources:\n  specs: ["specs/*/spec.md"]\n`);
    const gap = {
      file: SPEC,
      line: 3,
      heading: 'Returns',
      marker: 'clarification',
      text: 'who pays the return label?',
      decider: 'priya',
      because: 'nothing claims this, so it goes to the default',
      state: 'open',
      related: [],
    };
    expect(await call('list_gaps', { limit: 1 })).toEqual({
      status: 'found',
      gaps: [gap],
      total: 2,
      undocumented: [],
      next: text('next.gaps'),
      open_follow_ups: [],
    });

    const question = { question: 'Who pays the label?', title: 'return label', origin: `${SPEC}:3` };
    await call('ask_decider', question);
    expect(await call('list_gaps')).toMatchObject({ gaps: [{ state: 'asked', related: [{ id: ID, origin: `${SPEC}:3` }] }, { state: 'open' }] });

    await call('record_decision', { ...question, decision: 'The customer.', confirm_new: true });
    const file = `decisions/2027/03/${ID}-2.md`;
    const line = `- Who pays the label? The customer. ([${ID}-2](../../${file}))`;
    expect(await call('list_gaps', { paths: ['specs/001-returns'] })).toMatchObject({
      gaps: [{ state: 'answered' }, { state: 'open' }],
      undocumented: [{ id: `${ID}-2`, origin: `${SPEC}:3`, file, line_to_add: line }],
    });

    repo.write(SPEC, `# Returns\n\n${line}\n`);
    expect(await call('list_gaps')).toMatchObject({ status: 'none', gaps: [], undocumented: [], next: text('next.gaps_none') });
  });
});
