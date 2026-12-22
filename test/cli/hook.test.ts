import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderDecision } from '../../src/decisions.js';
import { text } from '../../src/texts.js';
import { decision } from '../history/decision.js';
import { buildPackage, cliRepo } from './binary.js';

const hook = readFileSync(resolve(import.meta.dirname, '..', '..', 'examples', 'git-hooks', 'pre-push'), 'utf8');
const lines = hook.trimEnd().split('\n');
const command = lines.find((line) => line.startsWith('notmycall '))!.split(' ');

describe('the pre-push hook example', { timeout: 30_000 }, () => {
  const binary = buildPackage();

  it('never stops a push', () => {
    expect(lines[0]).toBe('#!/bin/sh');
    expect(lines.at(-1)).toBe('exit 0');
  });

  it('runs a notmycall command that lists what the branch leaves waiting on a person', () => {
    expect(command[0]).toBe('notmycall');
    const repo = cliRepo();
    try {
      repo.write('decisions/README.md', 'One file per decision.\n');
      repo.commit('Start');
      repo.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      repo.git('checkout', '--quiet', '-b', 'pricing');
      const pricing = decision('2027-02-03-pricing', {
        status: 'assumed',
        question: 'Do we show prices with tax?',
        decidedBy: 'agent',
        via: 'agent',
        awaiting: 'jordan',
      });
      repo.write(`decisions/2027/02/${pricing.id}.md`, renderDecision(pricing));
      repo.commit('Show prices with tax');
      const { status, stdout } = binary.run(repo.root, command.slice(1));
      expect(status).toBe(0);
      const waiting = text('cli.found_waiting', { person: 'jordan' });
      expect(stdout).toContain(`${pricing.id}   assumed on 2027-02-03   ${waiting}`);
    } finally {
      repo.remove();
    }
  });
});
