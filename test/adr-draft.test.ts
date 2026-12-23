import { mkdtempSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { draftAdr, writeDraft } from '../src/adr-draft.js';
import { parseConfig } from '../src/config.js';
import { readAdr } from '../src/sources.js';
import { text } from '../src/texts.js';
import { createRepo } from './git-repo.js';
import { decision } from './history/decision.js';
import { removeFolder } from './remove-folder.js';

const SAMPLE = join(import.meta.dirname, 'fixtures', 'sources', 'docs');
const TEAM = 'people:\n  priya: {}\ndefault: priya\n';
const ID = '2027-03-02-gift-card-refund';
const LINK = `[${ID}](../../decisions/2027/03/${ID}.md)`;
const RECORDED = text('adr.recorded', { person: 'priya', date: '2027-03-02', link: LINK });

const refund = decision(ID, {
  title: 'gift card refund',
  question: 'Where does the refund of a gift card order go?',
  context: 'A gift card has no bank account behind it.',
  options: ['A new gift card', 'The bank account'],
  chosen: 0,
  decision: 'A new gift card',
  note: 'With the same expiry date.',
  file: `decisions/2027/03/${ID}.md`,
});

describe('draftAdr', () => {
  let repo: ReturnType<typeof createRepo>;
  let root: string;

  beforeEach(() => {
    repo = createRepo();
    root = repo.git('rev-parse', '--show-toplevel').trim();
  });

  afterEach(() => repo.remove());

  const config = (folder: string) => parseConfig(`${TEAM}sources:\n  adrs: [${folder}/*.md]\n`);
  function copy(folder: string, ...prefixes: string[]) {
    const names = readdirSync(join(SAMPLE, folder)).filter((name) => prefixes.some((prefix) => name.startsWith(prefix)));
    for (const name of names) repo.write(`docs/${folder}/${name}`, readFileSync(join(SAMPLE, folder, name), 'utf8'));
  }

  it('writes the next ADR of a folder that adr-tools keeps', () => {
    copy('adr', '0007', '0008');

    expect(draftAdr(root, config('docs/adr'), refund)).toEqual({
      file: 'docs/adr/0009-gift-card-refund.md',
      markdown: [
        '# 9. gift card refund',
        'Date: 2027-03-02',
        '## Status',
        'Proposed',
        '## Context',
        refund.question,
        refund.context,
        text('adr.considered'),
        '* A new gift card\n* The bank account',
        '## Decision',
        'A new gift card',
        refund.note,
        RECORDED,
        '## Consequences',
        `${text('adr.consequences')}\n`,
      ].join('\n\n'),
    });
  });

  it('writes a MADR with the frontmatter that the newest one has', () => {
    copy('decisions', '0009', '0010');

    expect(draftAdr(root, config('docs/decisions'), refund)).toEqual({
      file: 'docs/decisions/0011-gift-card-refund.md',
      markdown: [
        '---\nstatus: proposed\ndate: 2027-03-02\ndecision-makers: priya\n---',
        '# gift card refund',
        '## Context and Problem Statement',
        refund.question,
        refund.context,
        '## Considered Options',
        '* A new gift card\n* The bank account',
        '## Decision Outcome',
        'Chosen option: "A new gift card".',
        refund.note,
        RECORDED,
        '### Consequences',
        `${text('adr.consequences')}\n`,
      ].join('\n\n'),
    });
  });

  it('writes an older MADR with its status in a list', () => {
    copy('decisions', '0011');

    const { markdown } = draftAdr(root, config('docs/decisions'), refund);

    expect(markdown).toContain('# gift card refund\n\n* Status: proposed\n* Deciders: priya\n* Date: 2027-03-02\n');
  });

  it.each([
    ['adr', ['0008']],
    ['decisions', ['0009']],
    ['decisions', ['0011']],
  ])('writes into %s what it reads as a proposed ADR, whatever the texts hold', (folder, prefixes) => {
    copy(folder, ...prefixes);
    const hostile = { ...refund, chosen: undefined, title: 'gift\n## Status', context: '## Status\n\nAccepted\n\n---\nstatus: accepted' };

    const { adr, problem } = readAdr(draftAdr(root, config(`docs/${folder}`), hostile).markdown, 'a.md');

    expect(problem).toBeUndefined();
    expect(adr).toMatchObject({ state: 'proposed', date: '2027-03-02', title: 'gift ## Status' });
    expect(adr.decision?.blocks[0]?.text).toBe('A new gift card');
  });

  it('starts at 0001 in the format of adr-tools when the folder has no ADR yet', () => {
    expect(draftAdr(root, config('docs/adr'), refund)).toMatchObject({
      file: 'docs/adr/0001-gift-card-refund.md',
      markdown: expect.stringMatching(/^# 1\. gift card refund\n/),
    });
  });

  it('gives no number where the others have none', () => {
    repo.write('docs/adr/use-postgres.md', '# Use Postgres\n\n## Status\n\nAccepted\n\n## Decision\n\nYes.\n');

    expect(draftAdr(root, config('docs/adr'), refund).file).toBe('docs/adr/gift-card-refund.md');
  });

  it('writes the file once, and drafts no second ADR from the same decision', () => {
    const draft = draftAdr(root, config('docs/adr'), refund);
    writeDraft(root, draft);

    expect(readFileSync(join(root, draft.file), 'utf8')).toBe(draft.markdown);
    expect(() => writeDraft(root, draft)).toThrow(text('adr.file_exists', { file: draft.file }));
    expect(() => draftAdr(root, config('docs/adr'), refund)).toThrow(text('adr.exists', { id: ID, file: draft.file }));
  });

  it('refuses a decision nobody made, and a config that names no ADRs', () => {
    const waiting = { ...refund, status: 'assumed' as const };

    expect(() => draftAdr(root, config('docs/adr'), waiting)).toThrow(text('adr.not_decided', { id: ID }));
    expect(() => draftAdr(root, parseConfig(TEAM), refund)).toThrow(
      text('adr.no_folder', { file: 'NOTMYCALL.yml', bin: 'notmycall' }),
    );
  });

  it.skipIf(process.platform === 'win32')('never writes through a link that leads out of the repo', () => {
    const outside = mkdtempSync(join(tmpdir(), 'notmycall-outside-'));
    try {
      symlinkSync(outside, join(root, 'adr'));

      expect(() => draftAdr(root, config('adr'), refund)).toThrow('adr');
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      removeFolder(outside);
    }
  });
});
