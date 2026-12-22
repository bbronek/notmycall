import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { Engine } from '../../src/engine.js';
import { createServer, syncWhileWaiting } from '../../src/mcp.js';
import { fakeClock, isolateFromGit, readDecision } from '../engine/repo.js';
import { FakeSlack } from '../transports/fake-slack.js';
import { resultOf, serverRepo } from './server.js';

isolateFromGit();

const ASKED = '2027-01-12T10:00:00Z';
const ID = '2027-01-12-guest-checkout';
const PRIYA = 'U012ABCDEF';
const MINUTE = 60_000;
const config = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'slack.yml'), 'utf8');

describe("the server's timer", () => {
  let repo: ReturnType<typeof serverRepo>;
  let client: Client;

  afterEach(async () => {
    await client.close();
    repo.remove();
  });

  it("records an answer from the server's timer while no tool call is made", async () => {
    repo = serverRepo(config);
    const slack = new FakeSlack();
    const stop = new AbortController();
    const clock = fakeClock(ASKED, async (elapsed) => {
      if (elapsed >= 5 * MINUTE && slack.messages()[0]?.reactions.get('two')?.length === 1) slack.react(PRIYA, 'two');
      if (elapsed >= 10 * MINUTE) stop.abort();
    });
    const options = { cwd: repo.root, now: clock.now, sleep: clock.sleep, slack: async () => slack };
    const engine = new Engine(options);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await (await createServer(options, engine)).connect(serverSide);
    client = new Client({ name: 'parked-agent', version: '1.0.0' });
    await client.connect(clientSide);

    const asked = await client.callTool({
      name: 'ask_decider',
      arguments: {
        question: 'Should guests be able to check out without an account while login is down?',
        title: 'guest checkout',
        options: ['Yes, email only', 'No, account required'],
        kind: 'scope',
        paths: ['app/checkout/cart.rb'],
        priority: 'urgent',
        why_urgent: 'Login is down and guests cannot pay.',
      },
    });
    expect(resultOf(asked)).toMatchObject({ status: 'pending', ticket: ID });
    await syncWhileWaiting(engine, stop.signal);

    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'decided', chosen: 1, decidedBy: 'priya' });
  });
});
