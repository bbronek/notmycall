import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Client as OlderClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport as OlderStdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import { readDecision } from '../engine/repo.js';
import { resultOf, serverProcess, serverRepo } from './server.js';

const config = 'people:\n  priya: {}\ndefault: priya\n';

const question = {
  question: 'Should guests be able to check out without an account?',
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 1,
  paths: ['app/checkout/cart.rb'],
};

const assumed = {
  status: 'assumed',
  id: expect.stringMatching(/^\d{4}-\d{2}-\d{2}-guest-checkout$/),
  file: expect.stringMatching(/^decisions\/(\d{4})\/(\d{2})\/\1-\2-\d{2}-guest-checkout\.md$/),
  decider: 'priya',
  because: 'nothing claims this, so it goes to the default',
  timed_out: false,
  next: text('next.assumed'),
  open_follow_ups: [],
};

describe('the MCP server', { timeout: 30_000 }, () => {
  let repo: ReturnType<typeof serverRepo>;
  let close: () => Promise<void>;

  afterEach(async () => {
    await close();
    repo.remove();
  });

  it('serves a client of the 2026-07-28 protocol', async () => {
    repo = serverRepo(config);
    const client = new Client(
      { name: 'current-client', version: '1.0.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    close = () => client.close();
    await client.connect(new StdioClientTransport(serverProcess(repo.root)));

    expect(client.getProtocolEra()).toBe('modern');
    expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28');
    expect(client.getInstructions()).toBe(text('server.instructions'));
    const { tools } = await client.listTools();
    expect(tools.find(({ name }) => name === 'ask_decider')?.description).toBe(text('tool.ask_decider'));
    const call = await client.callTool({ name: 'ask_decider', arguments: question });
    expect(call.isError).toBeFalsy();
    expect(resultOf(call)).toEqual(assumed);
    expect(call.structuredContent).toEqual(resultOf(call));
    expect(readDecision(repo.root, String(resultOf(call).id))?.askedBy).toBe('current-client');
  });

  it('serves a client of the 2025 protocol', async () => {
    repo = serverRepo(config);
    const client = new OlderClient({ name: 'older-client', version: '1.0.0' });
    close = () => client.close();
    await client.connect(new OlderStdioClientTransport(serverProcess(repo.root)));

    expect(client.getServerVersion()?.name).toBe('notmycall');
    expect(client.getInstructions()).toBe(text('server.instructions'));
    const { tools } = await client.listTools();
    expect(tools.find(({ name }) => name === 'ask_decider')?.description).toBe(text('tool.ask_decider'));
    const call = await client.callTool({ name: 'ask_decider', arguments: question });
    expect(call.isError).toBeFalsy();
    expect(resultOf(call)).toEqual(assumed);
    expect(call.structuredContent).toEqual(resultOf(call));
    expect(readDecision(repo.root, String(resultOf(call).id))?.askedBy).toBe('older-client');
  });
});
