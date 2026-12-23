import { describe, expect, it } from 'vitest';
import { anchor, readMarkdown } from '../src/markdown.js';

const lines = (...text: string[]) => text.join('\n');

describe('readMarkdown', () => {
  it('splits a document by heading, with the line of every block and the headings around it', () => {
    const { title, sections } = readMarkdown(
      lines('---', 'status: draft', '---', '# Returns', '', '## Refunds ##', 'Within', 'five days.', '', '### Partial', '- one', '  more', '- two'),
    );

    expect(title).toBe('Returns');
    expect(sections.slice(2)).toEqual([
      { heading: 'Refunds', level: 2, line: 6, around: [], blocks: [{ line: 7, text: 'Within five days.', listItem: false }] },
      {
        heading: 'Partial',
        level: 3,
        line: 10,
        around: ['Refunds'],
        blocks: [
          { line: 11, text: '- one more', listItem: true },
          { line: 13, text: '- two', listItem: true },
        ],
      },
    ]);
  });

  it('reads underlined headings, and a rule after an empty line as no heading', () => {
    const { sections } = readMarkdown(lines('Returns', '=======', '', 'Refunds', '-------', 'Text', '', '---', '', 'More'));

    expect(sections.map(({ heading, level }) => [heading, level])).toEqual([['', 0], ['Returns', 1], ['Refunds', 2]]);
  });

  it('leaves out fenced code and comments, and keeps the numbers of the lines after them', () => {
    const { sections } = readMarkdown(
      lines('```md', '# Not a heading', '```', '<!-- TODO', 'hidden -->after', '', 'Write `<!--` to open one.', '', 'End'),
    );

    expect(sections).toHaveLength(1);
    expect(sections[0]!.blocks).toEqual([
      { line: 5, text: 'after', listItem: false },
      { line: 7, text: 'Write `<!--` to open one.', listItem: false },
      { line: 9, text: 'End', listItem: false },
    ]);
  });

  it('gives each cell of a table the name of its column', () => {
    const { sections } = readMarkdown(lines('| Event | SMS |', '| --- | --- |', '| Order shipped | no |', '', 'After'));

    expect(sections[0]!.blocks.map(({ text }) => text)).toEqual(['Event: Order shipped; SMS: no', 'After']);
  });

  it('reads a megabyte of hostile lines at once', () => {
    const hostile = ['#', '|', '-', '[', '`', ' ', '*', '<!--'].map((part) => part.repeat(Math.floor(1_000_000 / part.length)));
    const started = performance.now();
    for (const line of hostile) readMarkdown(`${line}x\n${line}`);

    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe('anchor', () => {
  it.each([
    ['Open Questions', 'open-questions'],
    ['User Story 1 - Buy (Priority: P1)', 'user-story-1---buy-priority-p1'],
    ['Größe & Maße', 'größe--maße'],
  ])('writes %j as GitHub does', (heading, expected) => {
    expect(anchor(heading)).toBe(expected);
  });
});
