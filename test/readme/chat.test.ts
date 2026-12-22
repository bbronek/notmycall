import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../../src/mcp.js';
import { fakeClock, isolateFromGit, readDecision } from '../engine/repo.js';
import { resultOf, serverRepo } from '../mcp/server.js';

const ROOT = join(import.meta.dirname, '..', '..');
const chat = readFileSync(join(ROOT, 'docs', 'chat.md'), 'utf8').replaceAll('\r\n', '\n');
const config = readFileSync(join(ROOT, 'test', 'fixtures', 'config', 'example.yml'), 'utf8');

isolateFromGit();

describe('the instruction for an agent that asks in chat', () => {
  const clock = fakeClock('2026-11-24T10:09:41Z');
  let repo: ReturnType<typeof serverRepo>;
  let client: Client;

  afterEach(async () => {
    await client.close();
    repo.remove();
  });

  it('leaves one decision, no open question, and an answer for the next agent', async () => {
    const instruction = /```text\n([\s\S]*?)```/.exec(chat)![1]!;
    const [before] = instruction.split('Do not call');
    expect(before!.match(/[a-z]+_decision|who_decides/g)).toEqual([
      'find_decision',
      'who_decides',
      'record_decision',
      'who_decides',
    ]);

    repo = serverRepo(config);
    const server = await createServer({ cwd: repo.root, now: clock.now, sleep: clock.sleep });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'chat-agent', version: '1.0.0' });
    await server.connect(serverSide);
    await client.connect(clientSide);
    const call = async (name: string, args: Record<string, unknown>) =>
      resultOf(await client.callTool({ name, arguments: args }));

    const paths = ['app/checkout/cart.rb'];
    const topic = 'guest checkout without an account';
    expect(await call('find_decision', { topic, paths })).toMatchObject({ status: 'none' });
    const { decider } = await call('who_decides', { kind: 'scope', paths });
    const recorded = await call('record_decision', {
      question: 'Should guests check out without an account?',
      title: 'guest checkout',
      decision: 'No, account required',
      kind: 'scope',
      paths,
      said_by: decider,
      context: 'https://chat.example.com/decisions/42',
    });

    expect(readDecision(repo.root, String(recorded.id))).toMatchObject({ decidedBy: 'priya', via: 'chat' });
    expect(await call('check_decision', {})).toMatchObject({ status: 'open', tickets: [] });
    expect(await call('find_decision', { topic, paths })).toMatchObject({
      status: 'found',
      decisions: [{ decision: 'No, account required', decided_by: 'priya' }],
    });
  });
});
