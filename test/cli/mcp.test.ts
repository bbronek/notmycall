import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import { readDecision } from '../engine/repo.js';
import { resultOf } from '../mcp/server.js';
import { buildPackage, cliRepo } from './binary.js';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', name), 'utf8');

describe('notmycall mcp', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;
  let client: Client;

  afterEach(async () => {
    await client.close();
    repo.remove();
  });

  async function connect(config: string) {
    repo = cliRepo(config, 'priya@example.com');
    client = new Client({ name: 'cli-test', version: '1.0.0' });
    const server = { command: process.execPath, args: [binary.cli, 'mcp'], cwd: repo.root };
    await client.connect(new StdioClientTransport(server));
  }

  const call = async (name: string, args: Record<string, unknown> = {}) =>
    resultOf(await client.callTool({ name, arguments: args }));

  const json = (...args: string[]) => JSON.parse(binary.run(repo.root, [...args, '--json']).stdout) as unknown;

  it('serves the five tools, and finds a decision the command line answered', async () => {
    await connect(fixture('example.yml'));

    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name).sort()).toEqual([
      'ask_decider',
      'check_decision',
      'find_decision',
      'record_decision',
      'who_decides',
    ]);

    const asked = await call('ask_decider', {
      question: 'Should guests be able to check out without an account?',
      options: ['Yes, email only', 'No, account required'],
      kind: 'scope',
      paths: ['app/checkout/cart.rb'],
    });
    expect(asked).toMatchObject({ status: 'pending', decider: 'priya' });
    const ticket = String(asked.ticket);

    expect(binary.run(repo.root, ['answer', ticket, '2']).status).toBe(0);

    expect(await call('find_decision', { topic: 'guests check out without an account' })).toMatchObject({
      status: 'found',
      decisions: [{ id: ticket, state: 'decided', decision: 'No, account required', decided_by: 'priya' }],
    });
    expect(readDecision(repo.root, ticket)).toMatchObject({ askedBy: 'cli-test', via: 'inbox' });
  });

  it('prints with --json the same results the tools return', async () => {
    await connect(fixture('example.yml'));
    await call('ask_decider', { question: 'Which payment provider do we use for invoices?', kind: 'scope' });
    await call('record_decision', {
      question: 'Do invoices show prices with VAT?',
      decision: 'Yes, always with VAT.',
      said_by: 'priya',
    });

    expect(json('who', 'app/checkout/cart.rb', '--kind', 'dependencies')).toEqual(
      await call('who_decides', { kind: 'dependencies', paths: ['app/checkout/cart.rb'] }),
    );
    expect(json('inbox')).toEqual(await call('check_decision'));
    expect(json('log', 'invoices', 'VAT', 'prices')).toEqual(
      await call('find_decision', { topic: 'invoices VAT prices' }),
    );
  });

  it('reports the same problems through validate, --json and the tools while NOTMYCALL.yml is invalid', async () => {
    await connect(fixture('three-errors.yml'));

    const refused = await call('who_decides', { kind: 'scope' });
    expect(refused).toMatchObject({ status: 'refused', reason: 'config' });
    const hint = text('config.invalid_file', { file: 'NOTMYCALL.yml' });
    const report = [...(refused.messages as string[]), hint].join('\n');
    expect(binary.run(repo.root, ['validate']).stdout).toBe(`${report}\n`);
    expect(binary.run(repo.root, ['who', '--kind', 'scope', '--json'])).toMatchObject({ status: 1 });
    expect(json('who', '--kind', 'scope')).toEqual(refused);
    expect(json('log')).toEqual(refused);
  });
});
