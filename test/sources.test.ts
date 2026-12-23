import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Adr, readAdr, readSources } from '../src/sources.js';
import { text } from '../src/texts.js';
import { createRepo } from './git-repo.js';
import { removeFolder } from './remove-folder.js';

const SAMPLE = join(import.meta.dirname, 'fixtures', 'sources');

const adrTools = (status: string, more = '') =>
  `# 7. Use Postgres\n\nDate: 2026-03-04\n\n## Status\n\n${status}\n${more}\n## Decision\n\nWe use Postgres.\n`;

function summary({ title, state, date, amendedBy, decision }: Adr) {
  return { title, state, date, amendedBy, decided: decision?.blocks.map((block) => block.text) };
}

describe('readAdr', () => {
  it('reads an ADR of adr-tools, with what amends it', () => {
    const { adr, problem } = readAdr(adrTools('Accepted', '\nAmended by [9. Add a replica](0009-add-a-replica.md)\n'), 'a.md');

    expect(problem).toBeUndefined();
    expect(summary(adr)).toEqual({
      title: 'Use Postgres',
      state: 'accepted',
      date: '2026-03-04',
      amendedBy: '9. Add a replica',
      decided: ['We use Postgres.'],
    });
  });

  it('reads a MADR with frontmatter, and leaves its consequences out of the decision', () => {
    const markdown =
      '---\nstatus: "accepted"\ndate: 2026-03-04\n---\n\n# Use Postgres\n\n## Considered Options\n\n* MySQL\n\n' +
      '## Decision Outcome\n\nChosen option: "Postgres", because we know it.\n\n### Consequences\n\n* Good, because it is one.\n';

    expect(summary(readAdr(markdown, 'a.md').adr)).toEqual({
      title: 'Use Postgres',
      state: 'accepted',
      date: '2026-03-04',
      amendedBy: undefined,
      decided: ['Chosen option: "Postgres", because we know it.'],
    });
  });

  it('reads the status and the date of an older MADR from its list, and takes one without a status as accepted', () => {
    const outcome = '\n## Decision Outcome\n\nChosen option: "Postgres".\n';
    const older = readAdr(`# Use Postgres\n\n* Status: proposed\n* Deciders: Alex\n* Date: 2026-03-04\n${outcome}`, 'a.md');

    expect(summary(older.adr)).toMatchObject({ state: 'proposed', date: '2026-03-04' });
    expect(readAdr(`# Use Postgres\n${outcome}`, 'a.md').adr.state).toBe('accepted');
  });

  it.each([
    ['Superceded by [9. Use SQLite](0009-use-sqlite.md)', 'superseded'],
    ['superseded by ADR-0123', 'superseded'],
    ['Accepted\n\nSupercedes [2. Use MySQL](0002-use-mysql.md)', 'accepted'],
    ['Accepted, first proposed in May', 'accepted'],
    ['**Approved** by the board', 'accepted'],
    ['Not yet accepted', 'proposed'],
    ['In review', 'proposed'],
    ['Deprecated', 'deprecated'],
    ['Rejected', 'rejected'],
  ])('reads the status %j as %s', (status, state) => {
    expect(readAdr(adrTools(status), 'a.md').adr.state).toBe(state);
  });

  it.each([
    ['a status it does not know', adrTools('Parked'), text('sources.adr_status', { value: '"Parked"' })],
    [
      'a template nobody filled in',
      '---\nstatus: "{proposed | rejected | accepted}"\n---\n\n# Title\n\n## Decision\n\nYes.\n',
      text('sources.adr_status', { value: '"{proposed | rejected | accepted}"' }),
    ],
    ['no decision', '# Use Postgres\n\n## Status\n\nAccepted\n\n## Decision\n', text('sources.adr_decision')],
    ['no title', '## Status\n\nAccepted\n\n## Decision\n\nYes.\n', text('sources.adr_title')],
    ['broken frontmatter', '---\nstatus: [accepted\n---\n\n# A\n\n## Decision\n\nYes.\n', text('sources.adr_frontmatter')],
  ])('reports %s, and never takes it for accepted', (_, markdown, problem) => {
    const read = readAdr(markdown, 'a.md');

    expect(read.problem).toBe(problem);
    expect(read.adr.state).toBe('unreadable');
  });
});

describe('readSources', () => {
  let repo: ReturnType<typeof createRepo>;
  let root: string;

  beforeEach(() => {
    repo = createRepo();
    root = repo.git('rev-parse', '--show-toplevel').trim();
  });

  afterEach(() => repo.remove());

  const files = (sources: ReturnType<typeof readSources>) => sources.documents.map(({ source, file }) => `${source} ${file}`);

  it('reads the ADRs and specs of the sample, whichever tool wrote them', () => {
    const { documents, problems } = readSources(SAMPLE, {
      adrs: ['docs/adr/*.md', 'docs/decisions/*.md'],
      specs: ['specs/*/spec.md', 'docs/specs/**/*.md'],
    });
    const adrs = documents.filter((document) => document.source === 'adr');

    expect(problems).toEqual([]);
    expect(documents.length - adrs.length).toBe(5);
    expect(adrs.map(({ state }) => state)).toEqual([
      'accepted',
      'superseded',
      ...Array.from({ length: 7 }, () => 'accepted'),
      'proposed',
      'accepted',
      'rejected',
    ]);
  });

  it('skips the index and the template of a folder of ADRs, decision files and what is not Markdown', () => {
    repo.write('docs/adr/0001-use-postgres.md', adrTools('Accepted'));
    repo.write('docs/adr/README.md', '# Decisions\n');
    repo.write('docs/adr/templates/template.md', '# NUMBER. TITLE\n');
    repo.write('docs/adr/adr-template.md', '# Title\n');
    repo.write('docs/adr/diagram.png', '');
    repo.write('docs/adr/search.md', '---\nquestion: Which search?\ndecision: Postgres\n---\n');
    repo.write('docs/adr/archive/2025.md', '---\narchive: 2025\ndecisions: []\n---\n');

    const found = readSources(root, { adrs: ['docs/adr/**'], specs: ['docs/**'] });

    expect(files(found)).toEqual(['adr docs/adr/0001-use-postgres.md']);
    expect(found.problems).toEqual([]);
  });

  it('reads folders that start with a dot, and nothing when no folder matches', () => {
    repo.write('.specify/memory/constitution.md', '# Constitution\n');

    expect(files(readSources(root, { adrs: ['doc/adr/*.md'], specs: ['.specify/memory/constitution.md'] }))).toEqual([
      'spec .specify/memory/constitution.md',
    ]);
  });

  it.skipIf(process.platform === 'win32')('follows a link inside the repo, and reports one that leads out of it', () => {
    const outside = mkdtempSync(join(tmpdir(), 'notmycall-outside-'));
    try {
      repo.write('notes/search.md', '# Search\n');
      repo.write('specs/readme.md', '# Specs\n');
      symlinkSync('../notes/search.md', join(root, 'specs', 'search.md'));
      symlinkSync(join(outside, 'secret.md'), join(root, 'specs', 'gone.md'));
      writeFileSync(join(outside, 'host.md'), '# Host\n');
      symlinkSync(join(outside, 'host.md'), join(root, 'specs', 'host.md'));
      symlinkSync(outside, join(root, 'wiki'));

      const found = readSources(root, { adrs: [], specs: ['specs/*.md', 'wiki/*.md'] });

      expect(files(found)).toEqual(['spec specs/readme.md', 'spec specs/search.md']);
      expect(found.problems).toEqual([
        { file: 'specs/host.md', problem: text('sources.outside') },
        { file: 'wiki', problem: text('sources.outside') },
      ]);
    } finally {
      removeFolder(outside);
    }
  });

  it('reports a document that is too large to read', () => {
    repo.write('specs/all.md', 'x'.repeat(1024 * 1024 + 1));

    expect(readSources(root, { adrs: [], specs: ['specs/*.md'] })).toEqual({
      documents: [],
      problems: [{ file: 'specs/all.md', problem: text('sources.too_large', { max: 1024 }) }],
    });
  });
});
