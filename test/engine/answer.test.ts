import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Engine } from '../../src/engine.js';
import { stateDir} from '../../src/state.js';
import { text } from '../../src/texts.js';
import { type AskRequest, NotMyCallError } from '../../src/types.js';
import { removeFolder } from '../remove-folder.js';
import { decisionFile, engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ASKED = '2027-01-12T10:09:41Z';
const ANSWERED = '2027-01-12T10:24:10Z';
const ME = 'priya-patel';
const example = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'example.yml'), 'utf8');

const guestCheckout: AskRequest = {
  question: 'Should guests be able to check out without an account?',
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  kind: 'scope',
  paths: ['app/checkout/cart.rb'],
  askedBy: 'claude-code',
};

const launch: AskRequest = {
  question: 'When should the new pricing page go live?',
  title: 'pricing page launch',
  recommendation: 'Ship it on 1 March',
  askedBy: 'claude-code',
};

describe('Engine.answer', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  async function ask(request: AskRequest): Promise<string> {
    const result = await repo.engine(fakeClock(ASKED)).ask(request);
    if (result.status !== 'assumed' && result.status !== 'pending') throw new Error(`Not asked: ${result.status}`);
    return result.status === 'assumed' ? result.decision.id : result.ticket.id;
  }

  it('lists the question in the inbox and records an answer that overturns the assumption', async () => {
    repo = engineRepo();
    const id = await ask(guestCheckout);
    const engine = repo.engine(fakeClock(ANSWERED));

    expect(await engine.check()).toEqual({
      status: 'open',
      tickets: [
        expect.objectContaining({
          id,
          question: 'Should guests be able to check out without an account?',
          options: ['Yes, email only', 'No, account required'],
          recommendation: 0,
          priority: 'can-wait',
          decider: ME,
          askedBy: 'claude-code',
          askedAt: ASKED,
        }),
      ],
      next: text('next.open'),
      openFollowUps: [],
    });

    const decision = await engine.answer(id, { option: 1, text: 'B2B only, we need the VAT ID.', by: ME });

    const written = readDecision(repo.root, id);
    expect(written).toMatchObject({
      status: 'decided',
      decision: 'No, account required',
      note: 'B2B only, we need the VAT ID.',
      chosen: 1,
      assumed: 0,
      overturned: true,
      followUp: 'open',
      decidedBy: ME,
      via: 'inbox',
      decidedAt: ANSWERED,
    });
    expect(written).not.toHaveProperty('awaiting');
    expect(decision).toEqual(written);
    expect(await engine.check()).toMatchObject({ tickets: [] });
    const log = readFileSync(join(await stateDir(repo.root), 'events.jsonl'), 'utf8').trim().split('\n');
    expect(JSON.parse(log.at(-1) ?? '')).toEqual({
      at: ANSWERED,
      event: 'answered',
      id,
      priority: 'can-wait',
      asked_by: 'claude-code',
      decider: ME,
    });
  });

  it.each([
    ['with options, against an assumed option', guestCheckout, 'Only for orders under 100 EUR', true],
    ['without options, in the words the agent assumed', launch, '  ship it on 1 MARCH ', false],
    ['without options, in other words', launch, 'Ship it on 15 March', true],
    ['without options or an assumption', { ...launch, recommendation: undefined }, 'Ship it on 15 March', undefined],
  ])("records an answer in the person's own words to a question %s", async (_, request, words, overturned) => {
    repo = engineRepo();
    const id = await ask(request);
    await repo.engine(fakeClock(ANSWERED)).answer(id, { text: words, by: ME });

    const written = readDecision(repo.root, id);
    expect(written).toMatchObject({ status: 'decided', decision: words, customAnswer: true });
    expect(written).not.toHaveProperty('chosen');
    expect(written?.overturned).toBe(overturned);
    expect(written?.followUp).toBe(overturned ? 'open' : undefined);
  });

  it('keeps the review date someone added to the assumption', async () => {
    repo = engineRepo();
    const id = await ask(guestCheckout);
    const file = join(repo.root, decisionFile(id));
    writeFileSync(file, readFileSync(file, 'utf8').replace('\nvia:', '\nreview_after: 2027-06-01\nvia:'));

    await repo.engine(fakeClock(ANSWERED)).answer(id, { option: 0, by: ME });

    expect(readDecision(repo.root, id)).toMatchObject({ status: 'decided', reviewAfter: '2027-06-01' });
  });

  it.each([
    ['the option the agent assumed', '  yes, EMAIL only ', { decision: 'Yes, email only', chosen: 0, overturned: false }],
    ['another option', 'No, account required', { decision: 'No, account required', chosen: 1, overturned: true }],
  ])('takes a text that equals %s as that option', async (_, words, expected) => {
    repo = engineRepo();
    const id = await ask(guestCheckout);
    await repo.engine(fakeClock(ANSWERED)).answer(id, { text: words, by: ME });

    const written = readDecision(repo.root, id);
    expect(written).toMatchObject({ status: 'decided', ...expected });
    expect(written).not.toHaveProperty('customAnswer');
    expect(written).not.toHaveProperty('note');
  });

  it.each(['Yes, email', 'Yes, email only.', 'Yes email only'])(
    'keeps %j, which only comes close to an option, as own words',
    async (words) => {
      repo = engineRepo();
      const id = await ask(guestCheckout);
      await repo.engine(fakeClock(ANSWERED)).answer(id, { text: words, by: ME });

      const written = readDecision(repo.root, id);
      expect(written).toMatchObject({ decision: words, customAnswer: true, overturned: true, followUp: 'open' });
      expect(written).not.toHaveProperty('chosen');
    },
  );

  it('takes an answer to an assumption made in another clone only from the person it awaits', async () => {
    repo = engineRepo(example);
    const id = await ask(guestCheckout);
    repo.commit('Ask about guest checkout');
    const clone = join(mkdtempSync(join(tmpdir(), 'notmycall-')), 'clone');
    try {
      repo.git('clone', '--quiet', repo.root, clone);
      const engine = new Engine({ cwd: clone, ...fakeClock(ANSWERED) });

      await expect(engine.answer(id, { option: 1, by: 'sam' })).rejects.toThrow(
        new NotMyCallError(`sam cannot answer ${id}: it is priya's call.`),
      );
      await engine.answer(id, { option: 1, by: 'priya' });
      expect(readDecision(clone, id)).toMatchObject({ status: 'decided', decidedBy: 'priya', overturned: true });
    } finally {
      removeFolder(join(clone, '..'));
    }
  });

  it.each([
    ['2027-01-12-launch-date', 'There is no open question 2027-01-12-launch-date. Run notmycall inbox to list them.'],
    ...['../../../notes', '..\\..\\..\\notes'].map((id) => [
      id,
      `The decision id ${id} is not valid. An id holds lower-case letters, digits and hyphens.`,
    ]),
  ])('refuses an answer to %s, which is no open question, before reading any file by it', async (id, message) => {
    repo = engineRepo();
    repo.write('notes.json', 'Not a ticket');
    await ask({ ...guestCheckout, recommendation: undefined });

    await expect(repo.engine(fakeClock(ANSWERED)).answer(id, { option: 1, by: ME })).rejects.toThrow(
      new NotMyCallError(message),
    );
    const inbox = await repo.engine(fakeClock(ANSWERED)).check();
    expect(inbox).toMatchObject({ tickets: [{ id: '2027-01-12-guest-checkout' }] });
  });

  it.each([
    [{ option: 2 }, 'Question {id} has no option 3. Answer with one of its numbers or in your own words.'],
    [{ text: ' ' }, 'Answer {id} with one of its option numbers or in your own words.'],
  ])('refuses an answer that names nothing to record: %o', async (reply, message) => {
    repo = engineRepo();
    const id = await ask(guestCheckout);

    await expect(repo.engine(fakeClock(ANSWERED)).answer(id, { ...reply, by: ME })).rejects.toThrow(
      new NotMyCallError(message.replace('{id}', id)),
    );
    expect(readDecision(repo.root, id)).toMatchObject({ status: 'assumed' });
    const answers = join(await stateDir(repo.root), 'answers');
    expect(existsSync(answers) ? readdirSync(answers) : []).toEqual([]);
  });

  it('lets the decider change their mind, and opens a follow-up only when the choice changed', async () => {
    repo = engineRepo();
    const id = await ask({ ...guestCheckout, recommendation: undefined });
    const engine = repo.engine(fakeClock(ANSWERED));
    await engine.answer(id, { option: 0, by: ME });

    await engine.answer(id, { option: 0, text: 'Only in the EU for now.', by: ME });
    const again = readDecision(repo.root, id);
    expect(again).toMatchObject({ status: 'decided', chosen: 0, note: 'Only in the EU for now.' });
    expect(again).not.toHaveProperty('followUp');

    await engine.answer(id, { text: 'Only for orders under 100 EUR', by: ME });
    const changed = readDecision(repo.root, id);
    expect(changed).toMatchObject({ decision: 'Only for orders under 100 EUR', customAnswer: true, followUp: 'open' });
    expect(changed).not.toHaveProperty('note');
    expect(changed).not.toHaveProperty('overturned');
  });

  it('measures a changed mind against the assumption the agent proceeded on', async () => {
    repo = engineRepo();
    const id = await ask(guestCheckout);
    const engine = repo.engine(fakeClock(ANSWERED));

    await engine.answer(id, { option: 1, by: ME });
    expect(readDecision(repo.root, id)).toMatchObject({ assumed: 0, chosen: 1, overturned: true, followUp: 'open' });

    await engine.answer(id, { option: 0, by: ME });
    expect(readDecision(repo.root, id)).toMatchObject({ assumed: 0, chosen: 0, overturned: false, followUp: 'open' });
  });

  it('lets only the decider replace an answer already recorded', async () => {
    repo = engineRepo(example);
    const id = await ask({ ...guestCheckout, recommendation: undefined });
    const engine = repo.engine(fakeClock(ANSWERED));
    await engine.answer(id, { option: 0, by: 'priya' });

    await expect(engine.answer(id, { option: 1, by: 'sam' })).rejects.toThrow(
      new NotMyCallError(`sam cannot answer ${id}: it is priya's call.`),
    );
    await engine.answer(id, { option: 1, by: 'priya' });

    expect(readDecision(repo.root, id)).toMatchObject({ decision: 'No, account required', decidedBy: 'priya' });
  });
});
