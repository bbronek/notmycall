import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import { decisionFile, readDecision } from '../engine/repo.js';
import { buildPackage, cliRepo } from './binary.js';

describe('notmycall resolve and defer', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args);

  it('closes the follow-up of an overturned assumption', () => {
    repo = cliRepo();
    const options = ['--option', 'Yes', '--option', 'No', '--recommend', '1'];
    const { stdout } = notmycall('ask', 'Cache prices for a day?', ...options);
    const id = /decisions\/\d{4}\/\d{2}\/(\S+)\.md/.exec(stdout)?.[1] ?? '';
    notmycall('answer', id, '2');

    expect(notmycall('resolve', id)).toEqual({
      status: 0,
      stdout: `${text('cli.resolve_done', { file: decisionFile(id) })}\n`,
      stderr: '',
    });
    expect(readDecision(repo.root, id)).toMatchObject({ followUp: 'done' });
    expect(notmycall('resolve', id)).toEqual({
      status: 1,
      stdout: '',
      stderr: `${text('error.follow_up_missing', { id })}\n`,
    });
  });

  it('closes an answer whose spec needs no link to it', () => {
    repo = cliRepo();
    repo.write('specs/prices.md', '# Prices\n');
    const { stdout } = notmycall('ask', 'Cache prices for a day?', '--recommend', 'Yes', '--origin', 'specs/prices.md');
    const id = /decisions\/\d{4}\/\d{2}\/(\S+)\.md/.exec(stdout)?.[1] ?? '';
    expect(notmycall('answer', id, 'Yes').stdout).toContain(text('cli.answer_undocumented', { origin: 'specs/prices.md' }));

    expect(notmycall('resolve', id, '--document')).toEqual({
      status: 0,
      stdout: `${text('cli.resolve_document', { file: decisionFile(id), origin: 'specs/prices.md' })}\n`,
      stderr: '',
    });
    expect(notmycall('resolve', id, '--document')).toMatchObject({
      status: 1,
      stderr: `${text('error.document_closed', { id })}\n`,
    });
  });

  it('defers a question with the reason, which the inbox shows', () => {
    repo = cliRepo();
    const { stdout } = notmycall('ask', 'Which currency do invoices show?');
    const id = /check (\S+)\.$/m.exec(stdout)?.[1] ?? '';

    expect(notmycall('defer', id, 'Waiting for the tax adviser')).toEqual({
      status: 0,
      stdout: `${text('cli.defer_done', { id })}\n`,
      stderr: '',
    });
    const deferred = text('cli.inbox_deferred', { reason: 'Waiting for the tax adviser' });
    expect(notmycall('inbox').stdout).toContain(`Which currency do invoices show?\n${deferred}\n`);
    expect(notmycall('defer', id)).toMatchObject({ status: 2 });
  });
});
