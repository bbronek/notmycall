import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { runInit } from '../../src/init.js';
import { isolateFromGit } from '../engine/repo.js';
import { createRepo } from '../git-repo.js';

isolateFromGit();

const ADR = '# 1. Queue\n\n## Status\n\nAccepted\n\n## Decision\n\nPostgres.\n';

describe('runInit, in a repo with specs or ADRs', () => {
  let repo: ReturnType<typeof createRepo>;
  let root: string;

  beforeEach(() => {
    repo = createRepo();
    repo.git('config', 'user.name', 'Alex');
    root = repo.git('rev-parse', '--show-toplevel').trim();
  });

  afterEach(() => repo.remove());

  async function written(options = {}) {
    const { sources } = await runInit(root, options);
    const config = parse(readFileSync(join(root, 'NOTMYCALL.yml'), 'utf8')) as { sources?: object };
    expect(config.sources).toEqual(sources && Object.fromEntries(Object.entries(sources).filter(([, globs]) => globs.length > 0)));
    return sources;
  }

  it.each(['docs/adr', 'docs/adrs', 'doc/adr', 'docs/decisions', 'docs/architecture/decisions'])(
    'names the ADRs in %s',
    async (folder) => {
      repo.write(`${folder}/0001-queue.md`, ADR);

      expect(await written()).toEqual({ adrs: [`${folder}/**/*.md`], specs: [] });
    },
  );

  it('names the folder that adr-tools was told to use, unless it is outside the repo', async () => {
    repo.write('.adr-dir', 'architecture/log\n');
    repo.write('architecture/log/0001-queue.md', ADR);
    expect(await written()).toEqual({ adrs: ['architecture/log/**/*.md'], specs: [] });

    repo.write('.adr-dir', '../elsewhere\n');
    expect(await written({ force: true })).toBeUndefined();
  });

  it.each([
    ['plain specs', ['specs/returns.md'], ['specs/**/*.md']],
    ['specs under docs', ['docs/specs/returns/api.md'], ['docs/specs/**/*.md']],
    [
      'spec-kit, without its task lists and templates',
      ['specs/001-returns/spec.md', 'specs/001-returns/tasks.md', '.specify/memory/constitution.md', '.specify/templates/spec-template.md'],
      ['.specify/memory/constitution.md', 'specs/*/{spec,plan,research,data-model}.md'],
    ],
    [
      'OpenSpec, without its archive',
      ['openspec/specs/returns/spec.md', 'openspec/changes/add-labels/proposal.md', 'openspec/changes/archive/2026-01-01-old/proposal.md'],
      ['openspec/specs/**/*.md', 'openspec/changes/*/{proposal,design}.md'],
    ],
    ['Kiro', ['.kiro/specs/returns/requirements.md', '.kiro/specs/returns/tasks.md'], ['.kiro/specs/*/{requirements,design,bugfix}.md']],
  ])('names %s', async (_, files, specs) => {
    for (const file of files) repo.write(file, '# Returns\n');

    expect(await written()).toEqual({ adrs: [], specs });
  });

  it('adds them to a preset too, and leaves an existing config alone', async () => {
    repo.write('doc/adr/0001-queue.md', ADR);
    expect(await written({ preset: 'hybrid-team' })).toEqual({ adrs: ['doc/adr/**/*.md'], specs: [] });

    const before = readFileSync(join(root, 'NOTMYCALL.yml'), 'utf8');
    repo.write('specs/returns.md', '# Returns\n');
    expect(await runInit(root)).not.toHaveProperty('sources');
    expect(readFileSync(join(root, 'NOTMYCALL.yml'), 'utf8')).toBe(before);
  });

  it('names no folder that holds only an index or decision files', async () => {
    repo.write('docs/adr/README.md', '# Decisions\n');
    repo.write('docs/decisions/search.md', '---\nquestion: Which search?\ndecision: Postgres\n---\n');

    expect(await written()).toBeUndefined();
  });
});
