import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../../src/mcp.js';
import { stateDir } from '../../src/state.js';
import { text } from '../../src/texts.js';
import { writeLocalAnswer } from '../../src/transports/local.js';
import { fakeClock, isolateFromGit, readDecision } from '../engine/repo.js';
import { resultOf, serverRepo } from './server.js';

isolateFromGit();

const START = '2027-01-12T10:09:41Z';
const LATER = '2027-01-12T11:00:00Z';
const ID = '2027-01-12-guest-checkout';
const FILE = `decisions/2027/01/${ID}.md`;
const BECAUSE = 'product decides scope, and priya owns checkout';
const fixture = (...path: string[]) => readFileSync(join(import.meta.dirname, '..', 'fixtures', ...path), 'utf8');
const example = fixture('config', 'example.yml');

const guestCheckout = {
  question: 'Should guests be able to check out without an account?',
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  kind: 'scope',
  paths: ['app/checkout/cart.rb'],
};

describe('the MCP tools', () => {
  let repo: ReturnType<typeof serverRepo>;
  let client: Client | undefined;

  afterEach(async () => {
    await client?.close();
    repo.remove();
  });

  async function connect(clock = fakeClock(START)) {
    await client?.close();
    const server = await createServer({ cwd: repo.root, now: clock.now, sleep: clock.sleep });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test-client', version: '1.0.0' });
    await server.connect(serverSide);
    await client.connect(clientSide);
  }

  async function call(name: string, args: Record<string, unknown> = {}) {
    return resultOf(await client!.callTool({ name, arguments: args }));
  }

  it('lists the kinds the config defines after the description of ask_decider', async () => {
    repo = serverRepo(example);
    await connect();

    const { tools } = await client!.listTools();
    expect(tools.find(({ name }) => name === 'ask_decider')?.description).toBe(
      `${text('tool.ask_decider')} Kinds in NOTMYCALL.yml: ` +
        'scope, ux, copy, pricing, architecture, db-schema, dependencies, security.',
    );
  });

  it('finds a recorded decision by topic, and says when nothing is recorded', async () => {
    repo = serverRepo(example);
    await connect();
    await call('record_decision', { ...guestCheckout, decision: 'No, account required.', said_by: 'priya' });

    expect(await call('find_decision', { topic: 'guest checkout without an account' })).toEqual({
      status: 'found',
      decisions: [
        {
          id: ID,
          state: 'decided',
          question: guestCheckout.question,
          decision: 'No, account required.',
          decided_by: 'priya',
          decided_at: START,
          file: FILE,
          review_due: false,
          score: expect.any(Number),
        },
      ],
      next: text('next.found'),
      open_follow_ups: [],
    });
    expect(await call('find_decision', { topic: 'invoice rounding' })).toEqual({
      status: 'none',
      decisions: [],
      next: text('next.none'),
      open_follow_ups: [],
    });
  });

  it('explains who decides a kind of question about these paths', async () => {
    repo = serverRepo(example);
    await connect();

    expect(await call('who_decides', { kind: 'scope', paths: ['app/checkout/cart.rb'] })).toEqual({
      status: 'route',
      decider: 'priya',
      area: 'checkout',
      role: 'product',
      matched_by: 'role+area',
      because: BECAUSE,
      next: text('next.route'),
      open_follow_ups: [],
    });
  });

  it('takes the recommendation as an option number counted from 1', async () => {
    repo = serverRepo(example);
    await connect();

    expect(await call('ask_decider', { ...guestCheckout, recommendation: 2 })).toEqual({
      status: 'assumed',
      id: ID,
      file: FILE,
      decider: 'priya',
      because: BECAUSE,
      timed_out: false,
      next: text('next.assumed'),
      open_follow_ups: [],
    });
    expect(readDecision(repo.root, ID)).toMatchObject({ decision: 'No, account required', assumed: 1 });
  });

  it('returns a question nobody answered yet as a pending ticket', async () => {
    repo = serverRepo(example);
    await connect();

    expect(await call('ask_decider', guestCheckout)).toEqual({
      status: 'pending',
      ticket: ID,
      decider: 'priya',
      because: BECAUSE,
      asked_at: START,
      next: text('next.pending_can_wait'),
      open_follow_ups: [],
    });
  });

  it('returns related decisions in the shape of find_decision before asking again', async () => {
    repo = serverRepo(example);
    await connect();
    await call('ask_decider', { ...guestCheckout, recommendation: 1 });

    expect(await call('ask_decider', { ...guestCheckout, question: 'Can guests check out with no account?' })).toEqual({
      status: 'review_existing',
      related: [
        {
          id: ID,
          state: 'assumed',
          question: guestCheckout.question,
          decision: 'Yes, email only',
          decided_by: 'agent',
          decided_at: START,
          file: FILE,
          review_due: false,
          score: expect.any(Number),
        },
      ],
      next: text('next.review_existing'),
      open_follow_ups: [],
    });
  });

  it('refuses a question it cannot ask with the reason and what to fix', async () => {
    repo = serverRepo(example);
    await connect();

    expect(await call('ask_decider', { ...guestCheckout, priority: 'fyi' })).toEqual({
      status: 'refused',
      reason: 'invalid',
      messages: [text('ask.fyi_recommendation')],
      next: text('next.refused_invalid'),
      open_follow_ups: [],
    });
  });

  it('lists the open tickets, and waits on one as long as wait_seconds says', async () => {
    repo = serverRepo(example);
    await connect();
    await call('ask_decider', guestCheckout);

    expect(await call('check_decision')).toEqual({
      status: 'open',
      tickets: [{ ticket: ID, decider: 'priya', priority: 'can-wait', asked_at: START }],
      next: text('next.open'),
      open_follow_ups: [],
    });
    const clock = fakeClock(START);
    await connect(clock);
    expect(await call('check_decision', { ticket: ID, wait_seconds: 3 })).toMatchObject({ status: 'pending' });
    expect(clock.slept).toEqual([2000, 1000]);
  });

  it('lists an answer given between sessions as an open follow-up until check_decision resolves it', async () => {
    repo = serverRepo(example);
    await connect();
    await call('ask_decider', { ...guestCheckout, recommendation: 1 });
    await client!.close();
    const answer = { option: 1, by: 'priya', at: '2027-01-12T10:30:00Z', via: 'cli' as const };
    await writeLocalAnswer(await stateDir(repo.root), ID, answer);

    await connect(fakeClock(LATER));
    const followUp = {
      id: ID,
      question: guestCheckout.question,
      decision: 'No, account required',
      decided_by: 'priya',
      decided_at: '2027-01-12T10:30:00Z',
      file: FILE,
    };
    expect(await call('who_decides', { kind: 'scope' })).toMatchObject({ open_follow_ups: [followUp] });
    expect(await call('check_decision', { ticket: ID, resolve: true })).toEqual({
      status: 'decided',
      id: ID,
      file: FILE,
      decision: 'No, account required',
      decided_by: 'priya',
      custom_answer: false,
      overturned: true,
      next: text('next.decided', { file: FILE }),
      open_follow_ups: [],
    });
    expect(readDecision(repo.root, ID)).toMatchObject({ overturned: true, followUp: 'done' });
  });

  it('records a decision given in chat as said by the person named', async () => {
    repo = serverRepo(example);
    await connect();

    const result = await call('record_decision', {
      ...guestCheckout,
      decision: 'No, account required.',
      said_by: 'priya',
    });

    expect(result).toEqual({
      status: 'recorded',
      id: ID,
      file: FILE,
      next: text('next.recorded', { file: FILE }),
      open_follow_ups: [],
    });
    expect(readDecision(repo.root, ID)).toMatchObject({ decidedBy: 'priya', via: 'chat', askedBy: 'test-client' });
  });

  it('refuses every tool while NOTMYCALL.yml is invalid, with each problem and its location', async () => {
    repo = serverRepo(fixture('config', 'three-errors.yml'));
    await connect();
    const refused = {
      status: 'refused',
      reason: 'config',
      messages: [
        'priorities.blocking.wait: 45 is not a duration. Use a number and a unit, such as 45s, 15m, 4h or 2d.',
        'limits.allow_urgent: expected true or false.',
        'areas[1].owner: unknown person "samm". Did you mean "sam"?',
      ],
      next: text('config.invalid_file', { file: 'NOTMYCALL.yml' }),
      open_follow_ups: [],
    };

    expect(await call('find_decision', { topic: 'guest checkout' })).toEqual(refused);
    expect(await call('who_decides', { kind: 'scope' })).toEqual(refused);
    expect(await call('ask_decider', guestCheckout)).toEqual(refused);
    expect(await call('check_decision')).toEqual(refused);
    expect(await call('record_decision', { ...guestCheckout, decision: 'No.', said_by: 'priya' })).toEqual(refused);
  });
});
