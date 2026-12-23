import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { DEFAULTS } from '../src/defaults.js';
import { readMarkdown } from '../src/markdown.js';
import { findSources, sourcesNaming } from '../src/passages.js';
import { readAdr, readSources, type SourceDocument } from '../src/sources.js';

interface SampleQuestion {
  question: string;
  paths?: string[];
  answer?: string;
}

const SAMPLE = join(import.meta.dirname, 'fixtures', 'sources');
const { documents: sample } = readSources(SAMPLE, {
  adrs: ['docs/adr/*.md', 'docs/decisions/*.md'],
  specs: ['docs/specs/*.md', 'specs/*/spec.md'],
});
const questions = ['questions.yml', 'held-out.yml'].flatMap(
  (file): SampleQuestion[] => parse(readFileSync(join(SAMPLE, file), 'utf8')),
);

const adr = (title: string, status: string, decision: string, file = 'docs/adr/1.md') =>
  readAdr(`# ${title}\n\n## Status\n\n${status}\n\n## Decision\n\n${decision}\n`, file).adr;

function spec(markdown: string, file = 'specs/returns.md'): SourceDocument {
  const document = readMarkdown(markdown);
  return { source: 'spec', file, title: document.title ?? file, document };
}

const settled = (documents: SourceDocument[], text: string) => findSources(documents, { text, settledOnly: true }, 3);
const found = (documents: SourceDocument[], text: string, paths?: string[]) =>
  findSources(documents, { text, paths, settledOnly: false }, 5);

describe('findSources, on the sample of a shop with twelve ADRs and five specs', () => {
  const documented = questions.filter(({ answer }) => answer !== undefined);
  const open = questions.filter(({ answer }) => answer === undefined);

  it('finds the document that settles a question for at least 29 of 35 questions', () => {
    const missed = documented.filter(({ question, answer }) => !settled(sample, question).some(({ file }) => file === answer));

    expect(documented).toHaveLength(35);
    expect(missed.length, missed.map(({ question }) => question).join('\n')).toBeLessThanOrEqual(6);
  });

  it('stops at most 1 of 35 questions that no document settles', () => {
    const stopped = open.filter(({ question }) => settled(sample, question).length > 0);

    expect(open).toHaveLength(35);
    expect(stopped.length, stopped.map(({ question }) => question).join('\n')).toBeLessThanOrEqual(1);
  });

  it('shows the document in a search for at least 33 of the 35 questions', () => {
    const missed = documented.filter(({ question, answer }) => !found(sample, question).some(({ file }) => file === answer));

    expect(missed.length, missed.map(({ question }) => question).join('\n')).toBeLessThanOrEqual(2);
  });
});

describe('findSources', () => {
  const returns = spec(
    '# Returns\n\n## Refunds\n\nA refund goes to the original payment method within five days.\n\n' +
      'A partial refund keeps the shipping fee.\n\n## Open questions\n\n- Who pays the refund of a damaged gift card?\n',
  );

  it('points to the file, the heading and the line of the passage that shares the topic', () => {
    expect(settled([returns], 'Does the refund go to the original payment method?')).toEqual([
      {
        source: 'spec',
        state: 'current',
        file: 'specs/returns.md',
        title: 'Returns',
        heading: 'Refunds',
        line: 5,
        excerpt: 'A refund goes to the original payment method within five days.',
        match: expect.any(Number),
      },
    ]);
  });

  it('never takes an open question or a proposed ADR for an answer, but shows both in a search', () => {
    const proposed = adr('Refund gift cards', 'Proposed', 'We refund a damaged gift card to its sender.');
    const question = 'Who pays the refund of a damaged gift card?';

    expect(settled([returns, proposed], question)).toEqual([]);
    expect(found([returns, proposed], question).map(({ state }) => state).sort()).toEqual(['open', 'proposed']);
  });

  it.each(['Superseded by ADR 9', 'Deprecated', 'Rejected'])('leaves out an ADR that is %s', (status) => {
    const old = adr('Refund gift cards', status, 'We refund a damaged gift card to its sender.');

    expect(found([old], 'Refund a damaged gift card to its sender')).toEqual([]);
  });

  it('answers a topic of two words from an ADR only when it has both, and they are rare', () => {
    const queue = adr('Run jobs on Postgres', 'Accepted', 'The queue is a Postgres table.');

    expect(settled([queue, returns], 'Postgres queue?')).toHaveLength(1);
    expect(settled([queue, returns], 'Redis queue?')).toEqual([]);
    expect(settled([returns], 'Refund method?')).toEqual([]);
  });

  it('shows in a search the passages that name a path of the question, whatever the words', () => {
    const api = adr('Serve REST', 'Accepted', 'Controllers live in `app/api/v1/`, one for each resource.');

    expect(found([api], 'Pagination', ['app/api/v1/orders.rb'])).toHaveLength(1);
    expect(found([api], 'Pagination', ['app/web/orders.rb'])).toEqual([]);
  });

  it('cuts a long passage at a word and gives one passage for each section', () => {
    const long = spec(`# Labels\n\n## Print\n\n${'Print the return label at home. '.repeat(20)}\n\nPrint the return label in a shop.\n`);
    const [only, ...others] = found([long], 'Print the return label');

    expect(others).toEqual([]);
    expect(only!.excerpt.length).toBeLessThanOrEqual(DEFAULTS.sources.excerptMaxLength);
    expect(only!.excerpt).toMatch(/\w\.{3}$/);
  });
});

describe('sourcesNaming', () => {
  const api = adr('Serve REST', 'Accepted', 'See app/api/v1/orders.rb and https://example.com/app/web/x.');

  it('finds the documents that name a file, or anything inside a folder', () => {
    for (const path of ['app/api/v1/orders.rb', 'app/api', './app/api/']) expect(sourcesNaming([api], path, 5)).toHaveLength(1);
    for (const path of ['app/web', 'app/api/v2', '.']) expect(sourcesNaming([api], path, 5)).toEqual([]);
  });
});
