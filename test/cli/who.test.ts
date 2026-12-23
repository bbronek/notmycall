import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildPackage, cliRepo } from './binary.js';

const example = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'example.yml'), 'utf8');

describe('notmycall who', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args);

  it('says who decides about a path, and why, with or without the word who', () => {
    repo = cliRepo(example);

    const checkout = {
      status: 0,
      stdout: 'priya decides, because product decides scope, and priya owns checkout.\n',
      stderr: '',
    };
    expect(notmycall('app/checkout/cart.rb', '--kind', 'scope')).toEqual(checkout);
    expect(notmycall('who', 'app/checkout/cart.rb', '--kind', 'scope')).toEqual(checkout);
    expect(notmycall('who', './app/checkout/cart.rb', '--kind', 'scope')).toEqual(checkout);
    expect(notmycall('who', 'lib/tasks/cleanup.rake').stdout).toBe(
      'alex decides, because nothing claims this, so it goes to the default.\n',
    );
  });
});
