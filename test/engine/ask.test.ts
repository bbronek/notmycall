import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stateDir, TicketStore } from '../../src/state.js';
import type { AskRequest} from '../../src/types.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const START = '2027-01-12T10:09:41Z';
const example = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'example.yml'), 'utf8');

const guestCheckout: AskRequest = {
  question: 'Should guests be able to check out without an account?',
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  context: 'The cart requires a signed-in user today. Guest checkout would need an email-only order.',
  kind: 'scope',
  paths: ['app/checkout/cart.rb'],
  askedBy: 'claude-code',
};

function pendingAssumedAndFyi(request: AskRequest): AskRequest[] {
  return [
    { ...request, priority: 'can-wait', recommendation: undefined, confirmNew: true },
    { ...request, priority: 'can-wait', confirmNew: true },
    { ...request, priority: 'fyi', confirmNew: true },
  ];
}

describe('Engine.ask', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  function decisionFiles(): string[] {
    const dir = join(repo.root, 'decisions', '2027', '01');
    return existsSync(dir) ? readdirSync(dir) : [];
  }

  async function openTickets() {
    return new TicketStore(await stateDir(repo.root)).list();
  }

  it('records a can-wait question with a recommendation as an assumption without waiting', async () => {
    repo = engineRepo();
    const clock = fakeClock(START);
    const result = await repo.engine(clock).ask(guestCheckout);

    expect(decisionFiles()).toEqual(['2027-01-12-guest-checkout.md']);
    const written = readDecision(repo.root, '2027-01-12-guest-checkout');
    expect(written).toStrictEqual({
      id: '2027-01-12-guest-checkout',
      status: 'assumed',
      title: 'guest checkout',
      question: 'Should guests be able to check out without an account?',
      decision: 'Yes, email only',
      options: ['Yes, email only', 'No, account required'],
      assumed: 0,
      awaiting: 'priya-patel',
      context: 'The cart requires a signed-in user today. Guest checkout would need an email-only order.',
      kind: 'scope',
      paths: ['app/checkout/cart.rb'],
      priority: 'can-wait',
      decidedBy: 'agent',
      via: 'agent',
      askedBy: 'claude-code',
      askedAt: START,
      decidedAt: START,
      file: 'decisions/2027/01/2027-01-12-guest-checkout.md',
    });
    expect(result).toEqual({
      status: 'assumed',
      decision: written,
      route: expect.objectContaining({
        because: 'no role decides scope, and nothing claims this, so it goes to the default',
      }),
      next: 'Proceed on your recommendation. A different answer will come back as an open follow-up.',
      openFollowUps: [],
    });
    expect(clock.slept).toEqual([]);
  });

  it('refuses an fyi question without a recommendation and writes nothing', async () => {
    repo = engineRepo();
    const request = { ...guestCheckout, recommendation: undefined, priority: 'fyi' as const };
    const result = await repo.engine(fakeClock(START)).ask(request);

    expect(result).toEqual({
      status: 'refused',
      reason: 'invalid',
      messages: ['recommendation: required for priority fyi. Give the answer you would assume.'],
      next: 'Fix what the messages name, then ask again.',
      openFollowUps: [],
    });
    expect(decisionFiles()).toEqual([]);
    expect(await openTickets()).toEqual([]);
  });

  it('records an fyi question as an assumption that awaits nobody, with no ticket', async () => {
    repo = engineRepo();
    const result = await repo.engine(fakeClock(START)).ask({ ...guestCheckout, priority: 'fyi' });

    expect(result.status).toBe('assumed');
    const written = readDecision(repo.root, '2027-01-12-guest-checkout');
    expect(written).toMatchObject({ status: 'assumed', priority: 'fyi' });
    expect(written).not.toHaveProperty('awaiting');
    expect(await openTickets()).toEqual([]);
  });

  it('opens a ticket and returns pending at once for a can-wait question without a recommendation', async () => {
    repo = engineRepo();
    const clock = fakeClock(START);
    const result = await repo.engine(clock).ask({ ...guestCheckout, recommendation: undefined });

    expect(result).toMatchObject({
      status: 'pending',
      ticket: { id: '2027-01-12-guest-checkout', decider: 'priya-patel', priority: 'can-wait', askedAt: START },
      next: 'Work on something else and call check_decision with this ticket later.',
    });
    expect(await openTickets()).toEqual([result.status === 'pending' && result.ticket]);
    expect(decisionFiles()).toEqual([]);
    expect(clock.slept).toEqual([]);
  });

  it.each([
    ['Windows paths in POSIX form', 'app\\checkout\\cart.rb'],
    ['paths that start with ./ without it', './app/checkout/cart.rb'],
  ])('routes by NOTMYCALL.yml and stores %s', async (_, path) => {
    repo = engineRepo(example);
    const request = { ...guestCheckout, recommendation: undefined, paths: [path] };
    await repo.engine(fakeClock(START)).ask(request);

    expect(await openTickets()).toEqual([
      expect.objectContaining({
        decider: 'priya',
        area: 'checkout',
        because: 'product decides scope, and priya owns checkout',
        paths: ['app/checkout/cart.rb'],
      }),
    ]);
  });

  it('refuses a question it cannot take as asked, naming every problem', async () => {
    repo = engineRepo();
    const engine = repo.engine(fakeClock(START));
    const invalid = await engine.ask({
      question: 'x'.repeat(501),
      title: 'checkout',
      options: ['Yes'],
      recommendation: 3,
      context: 'y'.repeat(2501),
      priority: 'urgent',
    });

    expect(invalid).toEqual({
      status: 'refused',
      reason: 'invalid',
      messages: [
        'question: 501 characters, more than 500. Shorten it.',
        'title: use 2 to 5 words, such as guest checkout.',
        'options: give 2 to 9 answers, or none.',
        'recommendation: there is no option 4. Give one of the option numbers, or the answer you would assume.',
        'context: 2501 characters, more than 2500. Shorten it.',
        'why_urgent: required for priority urgent. Say what is at risk right now.',
      ],
      next: 'Fix what the messages name, then ask again.',
      openFollowUps: [],
    });
    expect(await engine.ask({ question: ' ' })).toMatchObject({
      messages: ['question: required. Ask it in one sentence.'],
    });
    expect(await engine.ask({ ...guestCheckout, recommendation: '  ', priority: 'fyi' })).toMatchObject({
      messages: ['recommendation: empty. Give one of the option numbers, or the answer you would assume.'],
    });
    expect(decisionFiles()).toEqual([]);
    expect(await openTickets()).toEqual([]);
  });

  it('refuses every question while NOTMYCALL.yml is invalid', async () => {
    repo = engineRepo(example.replace('owner: sam', 'owner: samm'));

    expect(await repo.engine(fakeClock(START)).ask(guestCheckout)).toEqual({
      status: 'refused',
      reason: 'config',
      messages: ['areas[1].owner: unknown person "samm". Did you mean "sam"?'],
      next: 'Fix these in NOTMYCALL.yml. It is read again on every call, so no restart is needed.',
      openFollowUps: [],
    });
    expect(decisionFiles()).toEqual([]);
  });

  it('refuses every question while git cannot run in the repo, and keeps nothing in the working tree', async () => {
    repo = engineRepo();
    const path = process.env.PATH;
    vi.stubEnv('PATH', join(repo.root, 'no-git-here'));
    try {
      expect(await repo.engine(fakeClock(START)).ask(guestCheckout)).toMatchObject({
        status: 'refused',
        reason: 'config',
        messages: [`git cannot run in ${resolve(repo.root)}: spawn git ENOENT`],
        next: 'Make git run in this repo, then call again: notmycall keeps its state in the git directory.',
      });
    } finally {
      vi.stubEnv('PATH', path);
    }
    expect(readdirSync(repo.root)).toEqual(['.git']);
  });

  // Sixty asks start about 130 git processes, which takes Windows several seconds.
  it('gives pending questions, assumptions and fyis asked at the same instant their own ids', async () => {
    repo = engineRepo('people:\n  priya: {}\ndefault: priya\nlimits: { open_per_decider: 40 }\n');
    for (let round = 1; round <= 10; round++) {
      const kinds = pendingAssumedAndFyi({ ...guestCheckout, title: `guest checkout ${round}` });
      const results = await Promise.all([...kinds, ...kinds].map((ask) => repo.engine(fakeClock(START)).ask(ask)));

      const pending = results.flatMap((result) => (result.status === 'pending' ? [result.ticket.id] : []));
      const assumed = results.flatMap((result) => (result.status === 'assumed' ? [result.decision] : []));
      const base = `2027-01-12-guest-checkout-${round}`;
      const ids = [...pending, ...assumed.map(({ id }) => id)];
      expect(ids.sort()).toEqual([base, ...[2, 3, 4, 5, 6].map((n) => `${base}-${n}`)]);
      const waiting = assumed.filter(({ priority }) => priority === 'can-wait').map(({ id }) => id);
      const tickets = (await openTickets()).map(({ id }) => id).filter((id) => ids.includes(id));
      expect(tickets.sort()).toEqual([...pending, ...waiting].sort());
      for (const id of pending) expect(existsSync(join(repo.root, 'decisions', '2027', '01', `${id}.md`))).toBe(false);
      for (const { id, priority } of assumed) expect(readDecision(repo.root, id)).toMatchObject({ priority });
    }
  }, 30_000);
});
