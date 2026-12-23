import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DecisionLog } from '../../src/decisions.js';
import { stateDir } from '../../src/state.js';
import { text } from '../../src/texts.js';
import type { AskRequest } from '../../src/types.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ASKED = '2027-03-02T10:13:41Z';
const ID = '2027-03-02-gift-card-refund';
const TEAM = 'people:\n  priya: { role: product }\ndefault: priya\n';
const SPEC = 'docs/specs/returns.md';
const RETURNS =
  '# Returns\n\n## Refund method\n\nA refund goes to the original payment method, also for a gift card order.\n\n' +
  '## Exchange\n\nAn exchange is a return and a new order.\n';

const refund: AskRequest = {
  question: 'Where does the refund of a gift card order go?',
  title: 'gift card refund',
  options: ['A new gift card', 'The bank account'],
  recommendation: 0,
  origin: `${SPEC}#Refund Method`,
};

describe('Engine, with the document that a question completes', () => {
  let repo: ReturnType<typeof engineRepo>;

  beforeEach(() => {
    repo = engineRepo(TEAM);
    repo.write(SPEC, RETURNS);
  });

  afterEach(() => repo.remove());

  const engine = () => repo.engine(fakeClock(ASKED));

  it('keeps it in the ticket, the assumption and the answer', async () => {
    await engine().ask(refund);

    expect(await engine().check()).toMatchObject({ tickets: [{ id: ID, origin: `${SPEC}#refund-method` }] });
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'assumed', origin: `${SPEC}#refund-method` });
    await engine().answer(ID, { option: 1, by: 'priya' });
    expect(readDecision(repo.root, ID)).toMatchObject({ status: 'decided', origin: `${SPEC}#refund-method` });
  });

  it('keeps it for a decision from chat, and for a question that reopens one', async () => {
    await engine().record({ ...refund, decision: 'A new gift card.', origin: `./${SPEC}:3` });
    expect(readDecision(repo.root, ID)).toMatchObject({ origin: `${SPEC}:3` });

    const again = await engine().ask({ ...refund, origin: undefined, supersedes: ID, confirmNew: true });

    expect(again).toMatchObject({ status: 'assumed', decision: { origin: `${SPEC}:3` } });
  });

  it.each([
    ['a file that does not exist', 'docs/specs/refunds.md', text('ask.origin_missing', { file: 'docs/specs/refunds.md' })],
    ['a folder', 'docs/specs', text('ask.origin_missing', { file: 'docs/specs' })],
    ['a file outside the repo', '../returns.md', text('ask.origin_missing', { file: '../returns.md' })],
    ['an absolute path', '/etc/hosts', text('ask.origin_missing', { file: '/etc/hosts' })],
    ['a heading it does not have', `${SPEC}#fees`, text('ask.origin_heading', { file: SPEC, heading: 'fees' })],
    ['a line past its end', `${SPEC}:400`, text('ask.origin_line', { file: SPEC, line: 400, lines: 9 })],
  ])('refuses %s, for a question and for a decision from chat', async (_, origin, problem) => {
    const refused = { status: 'refused', reason: 'invalid', messages: [problem] };

    expect(await engine().ask({ ...refund, origin })).toMatchObject(refused);
    expect(await engine().record({ ...refund, decision: 'Yes.', origin })).toMatchObject(refused);
  });

  it.skipIf(process.platform === 'win32')('refuses a link that leads out of the repo', async () => {
    symlinkSync('/etc/hosts', join(repo.root, 'docs', 'specs', 'hosts.md'));

    expect(await engine().ask({ ...refund, origin: 'docs/specs/hosts.md' })).toMatchObject({ reason: 'invalid' });
  });

  it('refuses one that holds a secret', async () => {
    expect(await engine().ask({ ...refund, origin: `${SPEC}#ghp_${'a1B2'.repeat(9)}` })).toMatchObject({ reason: 'secret' });
  });

  it('does not stop a question on the section it names, since the asker says that it is silent', async () => {
    repo.write('NOTMYCALL.yml', `${TEAM}sources:\n  specs: [docs/specs/*.md]\n`);
    const question = 'Does the refund of a gift card order go to the original payment method?';

    expect(await engine().ask({ ...refund, question, origin: `${SPEC}#exchange` })).toMatchObject({ status: 'review_existing' });
    expect(await engine().ask({ ...refund, question })).toMatchObject({ status: 'assumed' });
  });

  const link = `decisions/2027/03/${ID}.md`;

  it('asks to write the answer into the document until the document names it', async () => {
    await engine().ask(refund);
    await engine().answer(ID, { option: 1, by: 'priya' });
    const origin = `${SPEC}#refund-method`;

    expect(await engine().check({ ticket: ID })).toMatchObject({
      status: 'decided',
      next: text('next.decided_undocumented', { file: link, origin }),
    });
    repo.write(SPEC, `${RETURNS}\nSee [the answer](../../${link}).\n`);
    expect(await engine().check({ ticket: ID })).toMatchObject({ next: text('next.decided', { file: link }) });
  });

  it('asks the same about a decision from chat, until a person closes it, and again once the answer changes', async () => {
    const recorded = await engine().record({ ...refund, decision: 'A new gift card.' });
    const next = text('next.recorded_undocumented', { file: link, origin: `${SPEC}#refund-method` });
    expect(recorded).toMatchObject({ status: 'recorded', next });

    await engine().closeDocument(ID);

    expect(readDecision(repo.root, ID)).toMatchObject({ documented: true });
    expect(await engine().check({ ticket: ID })).toMatchObject({ next: text('next.decided', { file: link }) });
    await expect(engine().closeDocument(ID)).rejects.toThrow(text('error.document_closed', { id: ID }));
    await engine().answer(ID, { text: 'The bank account.', by: 'priya' });
    expect(readDecision(repo.root, ID)).not.toHaveProperty('documented');
  });

  it('stays out of the archive as an old fyi note, since the document may link to its file', async () => {
    await engine().ask({ ...refund, priority: 'fyi' });
    await engine().ask({ ...refund, priority: 'fyi', origin: undefined, title: 'gift card note', confirmNew: true });

    const moved = new DecisionLog(repo.root, await stateDir(repo.root)).compact(new Date('2028-03-02T10:00:00Z'));

    expect(moved.map(({ id }) => id)).toEqual(['2027-03-02-gift-card-note']);
  });
});
