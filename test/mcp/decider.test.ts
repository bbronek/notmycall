import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, describe, expect, it } from 'vitest';
import { Engine } from '../../src/engine.js';
import { createServer } from '../../src/mcp.js';
import { text } from '../../src/texts.js';
import { agentInbox, ASKED, ID, peopleAndAgents, retries } from '../engine/agents.js';
import { fakeClock, isolateFromGit, readDecision } from '../engine/repo.js';
import { resultOf, serverProcess, serverRepo } from './server.js';

isolateFromGit();

const ANSWERED = '2027-03-02T10:14:03Z';
const REASON = 'ADR 7 caps retries at three, and the provider deduplicates for 24 hours.';
const NEXT = 'Proceed on this answer from cto. alex confirms it before merge.';

const DECIDER = text('server.instructions_decider', { agent: 'cto', roles: 'tech-lead', owner: 'alex' });

describe('an MCP session started as an agent decider', { timeout: 30_000 }, () => {
  let repo: ReturnType<typeof serverRepo>;
  let client: Client | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
    repo.remove();
  });

  async function connect(agent?: string, clock = fakeClock(ANSWERED)) {
    const server = await createServer({ cwd: repo.root, now: clock.now, sleep: clock.sleep, agent });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test-client', version: '1.0.0' });
    await server.connect(serverSide);
    await client.connect(clientSide);
    return client;
  }

  async function ask(request = retries) {
    const clock = fakeClock(ASKED);
    return new Engine({ cwd: repo.root, now: clock.now, sleep: clock.sleep }).ask(request);
  }

  async function call(name: string, args: Record<string, unknown> = {}) {
    return resultOf(await client!.callTool({ name, arguments: args }));
  }

  async function spawn(args: string[], env: Record<string, string> = {}) {
    client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(new StdioClientTransport(serverProcess(repo.root, env, args)));
    return client;
  }

  it('keeps the decider instructions within the 512 characters every client reads in full', async () => {
    repo = serverRepo(peopleAndAgents());

    expect(DECIDER.length).toBeLessThanOrEqual(512);
    expect((await connect('cto')).getInstructions()?.length).toBeLessThanOrEqual(512);
  });

  it('starts as the agent decider that --agent names, ahead of NOTMYCALL_AGENT', async () => {
    repo = serverRepo(peopleAndAgents());

    expect((await spawn(['--agent', 'cto'], { NOTMYCALL_AGENT: 'dev-1' })).getInstructions()).toBe(DECIDER);
  });

  it('lists only the questions routed to it, as decide requests with options numbered from 1', async () => {
    repo = serverRepo(peopleAndAgents());
    await ask();
    await ask({ question: 'Should the free plan allow two projects or three?', kind: 'pricing', askedBy: 'dev-2' });
    await connect('cto');

    expect(await call('list_questions')).toEqual({
      status: 'open',
      questions: [
        {
          v: 1,
          op: 'decide',
          ticket: {
            id: ID,
            title: 'webhook retries',
            question: retries.question,
            options: ['Three times', 'Five times'],
            recommendation: 2,
            kind: 'architecture',
            paths: ['app/webhooks/retry.rb'],
            priority: 'can-wait',
          },
          route: { decider: 'cto', because: expect.stringContaining('tech-lead') },
          sources: [],
          asked_by: 'dev-1',
          asked_at: ASKED,
          answer_by: '2027-03-02T10:23:41Z',
        },
      ],
      next: text('next.agent_questions'),
    });
  });

  it('lists with each question what the ADRs say about it', async () => {
    repo = serverRepo(`${peopleAndAgents()}\nsources:\n  adrs: [docs/adr/*.md]\n`);
    repo.write(
      'docs/adr/0007-webhooks.md',
      '# 7. Retry failed webhooks\n\nDate: 2026-05-04\n\n## Status\n\nAccepted\n\n## Decision\n\nWe retry three times.\n',
    );
    await ask({ ...retries, confirmNew: true });
    await connect('cto');

    expect(await call('list_questions')).toMatchObject({
      questions: [{ sources: [{ source: 'adr', file: 'docs/adr/0007-webhooks.md', excerpt: 'We retry three times.' }] }],
    });
  });

  it('lists no questions when none waits for it, and at most the limit otherwise', async () => {
    repo = serverRepo(peopleAndAgents());
    await connect('cto');

    expect(await call('list_questions')).toEqual({
      status: 'none',
      questions: [],
      next: text('next.agent_no_questions'),
    });
    await ask();
    await ask({ ...retries, question: 'Should webhooks time out after 10 seconds or 30?', title: 'webhook timeout' });
    expect(await call('list_questions', { limit: 1 })).toMatchObject({ questions: [{ ticket: { id: ID } }] });
  });

  const answer = { ticket: ID, option: 1, confidence: 0.85, reason: REASON, model: 'example-model-1' };

  it('records a confident answer at once for its owner to confirm', async () => {
    repo = serverRepo(peopleAndAgents());
    await ask();
    await connect('cto');

    expect(await call('answer_question', answer)).toEqual({
      status: 'recorded',
      id: ID,
      file: `decisions/2027/03/${ID}.md`,
      awaiting: 'alex',
      next: text('next.agent_recorded', { file: `decisions/2027/03/${ID}.md`, owner: 'alex' }),
    });
    expect(readDecision(repo.root, ID)).toMatchObject({
      status: 'assumed',
      decidedBy: 'cto',
      assumedBy: 'cto',
      decidedAt: ANSWERED,
      reason: REASON,
      model: 'example-model-1',
    });
  });

  it('answers a blocking question from another session within the wait', async () => {
    repo = serverRepo(peopleAndAgents());
    const decider = await connect('cto');
    const asking = fakeClock(ASKED, async (elapsed) => {
      if (elapsed === 4_000) await decider.callTool({ name: 'answer_question', arguments: answer });
    });
    const server = await createServer({ cwd: repo.root, now: asking.now, sleep: asking.sleep, agent: 'dev-1' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const asker = new Client({ name: 'asking-client', version: '1.0.0' });
    await server.connect(serverSide);
    await asker.connect(clientSide);

    const blocking = { ...retries, priority: 'blocking' };
    const result = resultOf(await asker.callTool({ name: 'ask_decider', arguments: blocking }));
    await asker.close();

    expect(result).toMatchObject({
      status: 'assumed',
      id: ID,
      decider: 'alex',
      assumed_by: 'cto',
      accountable: 'alex',
      reason: REASON,
      confidence: 0.85,
      next: NEXT,
    });
  });

  it('shows the asker why its agent decider handed a question over in a field of its own', async () => {
    repo = serverRepo(peopleAndAgents());
    await ask({ ...retries, priority: 'blocking' });
    await connect('cto');
    await call('answer_question', { ticket: ID, option: 2, confidence: 0.4, reason: REASON });
    await connect('dev-1');

    const result = await call('check_decision', { ticket: ID, wait_seconds: 0 });

    expect(result).toMatchObject({
      status: 'pending',
      decider: 'alex',
      agent_answer: { by: 'cto', option: 2, confidence: 0.4, reason: REASON },
    });
    expect(result.because).not.toContain(REASON);
  });

  async function refused(args: Record<string, unknown>, agent = 'cto') {
    await connect(agent);
    const result = await call('answer_question', { ...answer, ...args });
    expect(await (await agentInbox(repo.root)).read(String(args.ticket ?? ID))).toBeNull();
    return result;
  }

  it.each([
    ['an option out of range', { option: 3 }, 'option'],
    ['text over 500 characters', { option: undefined, text: 'x'.repeat(501) }, 'text'],
    ['a reason over 1,000 characters', { reason: 'x'.repeat(1001) }, 'reason'],
    ['a secret in the reason', { reason: `Use ${['gh', 'p_', 'a'.repeat(36)].join('')} for it.` }, 'reason'],
  ])('refuses an answer with %s and keeps nothing', async (_, args, field) => {
    repo = serverRepo(peopleAndAgents());
    await ask();

    const result = await refused(args);

    expect(result).toMatchObject({ status: 'refused', messages: [expect.stringMatching(`^${field}: `)] });
    expect(await call('answer_question', answer)).toMatchObject({ status: 'recorded' });
  });
});
