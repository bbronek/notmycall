import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import type { AskRequest } from '../../src/types.js';
import { decisionFile, engineRepo, fakeClock, isolateFromGit } from './repo.js';

isolateFromGit();

interface Paraphrase extends Pick<AskRequest, 'question' | 'kind' | 'paths'> {
  finds: string;
}

const fixture = (file: string) => readFileSync(join(import.meta.dirname, '..', 'fixtures', 'recall', file), 'utf8');
const config = fixture('NOTMYCALL.yml');
const decisions: Array<{ id: string }> = parse(fixture('decisions.yml'));
const paraphrases: Paraphrase[] = parse(fixture('paraphrases.yml'));

async function findsInFreshRepoWithOnlyTheFixture({ finds, ...request }: Paraphrase): Promise<boolean> {
  const repo = engineRepo(config);
  try {
    for (const { id, ...record } of decisions) repo.write(decisionFile(id), `---\n${stringify(record)}---\n`);
    const result = await repo.engine(fakeClock('2027-01-14T09:00:00Z')).ask(request);
    return result.status === 'review_existing' && result.related.some(({ id }) => id === finds);
  } finally {
    repo.remove();
  }
}

async function missed(questions: Paraphrase[]): Promise<string[]> {
  const misses: string[] = [];
  for (const paraphrase of questions) {
    if (!(await findsInFreshRepoWithOnlyTheFixture(paraphrase))) misses.push(paraphrase.finds);
  }
  return misses;
}

describe('Engine.ask, the recall of the ask-once guard', () => {
  it('finds the earlier decision among five candidates for at least 24 of 30 paraphrased questions', async () => {
    expect([decisions.length, paraphrases.length]).toEqual([50, 30]);
    const misses = await missed(paraphrases);
    expect(paraphrases.length - misses.length, `missed ${misses.join(', ')}`).toBeGreaterThanOrEqual(24);
  }, 60_000);
});
