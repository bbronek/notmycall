import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commitProblems } from '../scripts/check-commits.js';
import { createRepo } from './git-repo.js';

describe('commitProblems', () => {
  it.each([
    'feat: add the inbox',
    'feat(routing): resolve a route with its reason',
    'fix(slack)!: drop the legacy reply format',
    'docs(readme): add the skeleton\n\nThe first screen names the tool and how to install it.',
    'feat(config)!: rename the default key\n\nBREAKING CHANGE: default replaces owner.',
    'feat: add the inbox\n\nCo-authored-by: Someone <someone@example.com>\nSigned-off-by: Someone <someone@example.com>',
    'feat: add the inbox\n\nGenerated with a code assistant',
  ])('accepts %j', (message) => {
    expect(commitProblems(message)).toEqual([]);
  });

  it.each([
    ['Add the inbox', "the subject must read 'type(scope): subject', lower case after the colon"],
    ['feature: add the inbox', "the subject must read 'type(scope): subject', lower case after the colon"],
    ['feat(Routing): add routes', "the subject must read 'type(scope): subject', lower case after the colon"],
    ['feat: Add the inbox', "the subject must read 'type(scope): subject', lower case after the colon"],
    ['fixup! feat: add the inbox', "the subject must read 'type(scope): subject', lower case after the colon"],
    [`feat: ${'a'.repeat(67)}`, 'the subject is longer than 72 characters'],
    ['feat: add the inbox.', 'the subject ends with a period'],
    ['feat: add the inbox\nwith a body on line two', 'the second line must be empty'],
    ['feat: add the inbox \u2014 at last', 'the message holds a character outside plain ASCII'],
    ['feat: add the inbox\n\nIt\u2019s done.', 'the message holds a character outside plain ASCII'],
    ['feat: add the inbox\n\n\tindented', 'the message holds a character outside plain ASCII'],
    ['chore: wip', 'the subject does not say what changed'],
    ['fix: address review comments', 'the subject does not say what changed'],
    ['test: fix the tests', 'the subject does not say what changed'],
  ])('rejects %j', (message, problem) => {
    expect(commitProblems(message)).toContain(problem);
  });
});

describe('check:commits', () => {
  let repo: ReturnType<typeof createRepo>;
  beforeEach(() => {
    repo = createRepo();
  });
  afterEach(() => {
    repo.remove();
  });

  it('checks every commit from the first one, or only those after a base', () => {
    repo.commit('Initial commit');
    const base = repo.git('rev-parse', 'HEAD').trim();
    repo.commit('feat: add the inbox');

    const all = repo.run('check-commits.ts');
    expect(all.status).toBe(1);
    expect(all.stderr).toContain('Initial commit');
    expect(all.stderr).toContain('1 of 2 commit messages break the rules.');

    const after = repo.run('check-commits.ts', base);
    expect(after.status).toBe(0);
    expect(after.stdout).toContain('Every commit message follows the rules (1).');
  });
});
