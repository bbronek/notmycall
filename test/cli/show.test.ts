import { afterEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { renderDecision } from '../../src/decisions.js';
import { toFields } from '../../src/record.js';
import { text } from '../../src/texts.js';
import type { Decision } from '../../src/types.js';
import { decision as made } from '../history/decision.js';
import { buildPackage, cliRepo } from './binary.js';

const decision = (id: string, fields: Partial<Decision> = {}) => made(id, { decidedBy: 'priya', ...fields });

const first = decision('2027-01-05-search-engine', { question: 'Which search engine?', decision: 'Postgres.' });
const second = decision('2027-02-01-search-engine', {
  question: 'Which search engine?',
  decision: 'Elasticsearch.',
  decidedBy: 'sam',
  supersedes: first.id,
});
const noRef = text('cli.arguments', { bin: 'notmycall', command: 'show', expected: '<id>[@<ref>]' });
const replaced: Decision = { ...first, status: 'superseded', supersededBy: second.id };

describe('notmycall show', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  function history() {
    repo = cliRepo();
    repo.write(`decisions/2027/01/${first.id}.md`, renderDecision(first));
    repo.commit('Search with Postgres');
    repo.git('tag', 'v0.1');
    repo.write(`decisions/2027/01/${first.id}.md`, renderDecision(replaced));
    repo.write(`decisions/2027/02/${second.id}.md`, renderDecision(second));
    repo.commit('Search with Elasticsearch');
    repo.git('tag', 'v0.2');
    const commit = (rev: string) => {
      const [sha = '', time = ''] = repo.git('log', '-1', '--format=%H %at', rev).trim().split(' ');
      return { short: sha.slice(0, 7), day: new Date(Number(time) * 1000).toISOString().slice(0, 10) };
    };
    return { v1: commit('v0.1'), v2: commit('v0.2') };
  }

  it('prints a decision as it was at a ref, with the chain of decisions that replaced it', () => {
    const { v1, v2 } = history();
    const file = `decisions/2027/01/${first.id}.md`;
    const chain = [
      '',
      text('cli.chain'),
      `  ${second.id}   decided by sam on 2027-02-01   ${v2.short}  ${v2.day}`,
      `  ${first.id}   superseded                     ${v1.short}  ${v1.day}   ${text('cli.chain_this')}`,
    ];
    expect(binary.run(repo.root, ['show', `${first.id}@v0.1`])).toEqual({
      status: 0,
      stdout: [
        text('cli.show_at', { file, ref: 'v0.1', sha: v1.short, date: v1.day }),
        '',
        renderDecision(first).trimEnd(),
        ...chain,
        '',
      ].join('\n'),
      stderr: '',
    });
    expect(binary.run(repo.root, ['show', first.id]).stdout).toBe(
      [text('cli.show_file', { file }), '', renderDecision(replaced).trimEnd(), ...chain, ''].join('\n'),
    );
  });

  it('prints a decision from the archive that held it, and leaves out the chain of one nothing replaced', () => {
    repo = cliRepo();
    const fyi = decision('2027-01-02-old-fyi', { priority: 'fyi' });
    repo.write('decisions/archive/2027.md', `---\n${stringify({ archive: 2027, decisions: [toFields(fyi)] })}---\n`);
    repo.commit('Compact old decisions');
    const { stdout } = binary.run(repo.root, ['show', `${fyi.id}@HEAD`]);
    expect(stdout.split('\n').slice(2).join('\n')).toBe(renderDecision({ ...fyi, file: 'decisions/archive/2027.md' }));
  });

  it('prints the decision, the commit and the chain as JSON', () => {
    history();
    const { status, stdout } = binary.run(repo.root, ['show', `${first.id}@v0.1`, '--json']);
    expect(status).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      status: 'decision',
      id: first.id,
      ref: 'v0.1',
      commit: expect.objectContaining({ sha: repo.git('rev-parse', 'v0.1').trim(), subject: 'Search with Postgres' }),
      file: `decisions/2027/01/${first.id}.md`,
      record: toFields(first),
      chain: [
        expect.objectContaining({ id: second.id, state: 'decided', decided_by: 'sam' }),
        expect.objectContaining({ id: first.id, state: 'superseded', superseded_by: second.id }),
      ],
    });
    const now = JSON.parse(binary.run(repo.root, ['show', second.id, '--json']).stdout);
    expect(now).toMatchObject({ ref: null, commit: null });
  });

  it.each([
    ['an id that is not one', ['show', 'Search/Engine'], text('cli.id_invalid', { id: 'Search/Engine' })],
    ['a ref left out after @', ['show', `${first.id}@`], noRef],
  ])('refuses %s', (_, args, message) => {
    repo = cliRepo();
    expect(binary.run(repo.root, args)).toMatchObject({ status: 2, stderr: expect.stringContaining(message) });
  });
});
