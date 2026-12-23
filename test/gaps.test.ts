import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gapsIn, openGaps } from '../src/gaps.js';
import { parseConfig } from '../src/config.js';
import { readMarkdown } from '../src/markdown.js';
import { readAdr, readSources, type SourceDocument } from '../src/sources.js';
import type { Related } from '../src/types.js';

const FILE = 'docs/specs/returns.md';

function spec(...lines: string[]): SourceDocument {
  const document = readMarkdown(['# Returns', ...lines].join('\n'));
  return { source: 'spec', file: FILE, title: 'Returns', document };
}

const listed = (...lines: string[]) => gapsIn(spec(...lines)).map(({ line, marker, text }) => [line, marker, text]);

describe('gapsIn', () => {
  it.each<[string, string[], unknown[]]>([
    [
      'the markers of spec-kit, more than one in a line',
      ['- **FR-1** Refund by [NEEDS CLARIFICATION: card or invoice?] within [needs clarification: how many days?].'],
      [
        [2, 'clarification', 'card or invoice?'],
        [2, 'clarification', 'how many days?'],
      ],
    ],
    ['TBD and TODO with what follows them', ['Fee: TBD, by the end of May', '', 'TODO: pick a carrier for returns'], [
      [2, 'tbd', 'by the end of May'],
      [4, 'todo', 'pick a carrier for returns'],
    ]],
    ['TBD alone with the text around it', ['The return fee is TBD.'], [[2, 'tbd', 'The return fee is TBD.']]],
    ['a table row', ['| Country | Fee |', '| --- | --- |', '| Poland | TBD |'], [[4, 'tbd', 'Country: Poland; Fee: TBD']]],
    ['the items of an open questions section', ['## 7. Open Questions', '', '- Who pays the label?', '- [ ] Is there a fee?'], [
      [4, 'question', 'Who pays the label?'],
      [5, 'question', 'Is there a fee?'],
    ]],
    ['an open question written as a heading', ['## Open questions', '', '### Who pays the label?', '', 'Two carriers offer it.'], [
      [4, 'question', 'Who pays the label?'],
    ]],
  ])('finds %s', (_, lines, expected) => {
    expect(listed(...lines)).toEqual(expected);
  });

  it.each([
    ['a checklist that only names the marker', ['- [ ] No [NEEDS CLARIFICATION] markers remain']],
    ['a marker in code', ['Write `TODO` or `[NEEDS CLARIFICATION: ...]`.', '', '```', 'TODO: x', '```']],
    ['a marker in a comment', ['<!-- TODO: remove this hint -->']],
    ['the words in another sense', ['The TODO list app keeps todo items.']],
    [
      'questions that have an answer',
      [
        '## Open questions',
        '',
        '- [x] Who pays the label?',
        '- ~~Is there a fee?~~',
        '- How long? Answer: thirty days',
        '- Which carrier? DHL ([2027-03-02-carrier](../../decisions/2027/03/2027-03-02-carrier.md))',
        '- None.',
      ],
    ],
    ['an empty section', ['## Open questions', '', 'No open questions.']],
  ])('finds nothing in %s', (_, lines) => {
    expect(listed(...lines)).toEqual([]);
  });

  it('lists a proposed ADR as one gap, and nothing in an ADR that no longer counts', () => {
    const adr = (status: string) =>
      readAdr(`# 9. Queue\n\n## Status\n\n${status}\n\n## Decision\n\nPostgres, TBD in app/jobs/run.rb.\n`, 'docs/adr/9.md').adr;

    expect(gapsIn(adr('Proposed'))).toEqual([
      { file: 'docs/adr/9.md', line: 5, marker: 'proposed', text: 'Queue', paths: ['app/jobs/run.rb'] },
    ]);
    expect(gapsIn(adr('Accepted'))).toMatchObject([{ marker: 'tbd' }]);
    expect(gapsIn(adr('Superseded by ADR 12'))).toEqual([]);
  });

  it('finds the ten gaps of the sample and nothing else', () => {
    const { documents } = readSources(join(import.meta.dirname, 'fixtures', 'sources'), {
      adrs: ['docs/adr/*.md', 'docs/decisions/*.md'],
      specs: ['docs/specs/*.md', 'specs/*/spec.md'],
    });

    expect(documents.flatMap(gapsIn).map(({ file, line, marker }) => `${file.split('/').at(-2)} ${line} ${marker}`)).toEqual([
      'decisions 1 proposed',
      'specs 45 tbd',
      'specs 61 question',
      'specs 62 question',
      'specs 41 todo',
      '001-guest-checkout 65 clarification',
      '001-guest-checkout 66 clarification',
      '002-family-plan 42 clarification',
      '002-family-plan 62 question',
      '002-family-plan 63 question',
    ]);
  });
});

describe('openGaps', () => {
  const config = parseConfig(
    'people:\n  priya: {}\n  sam: {}\nareas:\n  - { name: billing, paths: ["app/billing/**"], owner: priya }\ndefault: sam\n',
  );
  const returns = spec('## Fees', '', 'Who pays the label is TBD.', '', '## Refunds', '', 'TODO: retries in app/billing/refund.rb', '', 'TBD: the refund of a gift card');
  const item = (state: Related['state'], question: string, origin?: string): Related => ({ id: 'a', state, question, origin, score: 0 });
  const states = (...items: Related[]) => openGaps([returns], items, config).map(({ state }) => state);

  it('names who decides by the paths that the passage names, else by the document', () => {
    expect(openGaps([returns], [], config).map(({ decider }) => decider)).toEqual(['sam', 'priya', 'sam']);
  });

  it('says what happened to a gap that a question names by its line, or by a heading with one gap', () => {
    expect(states(item('open', 'Any thoughts?', `${FILE}:8`))).toEqual(['open', 'asked', 'open']);
    expect(states(item('assumed', 'Any thoughts?', `${FILE}#fees`))).toEqual(['assumed', 'open', 'open']);
    expect(states(item('decided', 'Any thoughts?', `${FILE}#refunds`))).toEqual(['open', 'open', 'open']);
  });

  it('finds the question by its words too, more easily with the same document as its origin', () => {
    expect(states(item('decided', 'Where does a gift card refund go?', FILE))).toEqual(['open', 'open', 'answered']);
    expect(states(item('decided', 'Where does a gift voucher go?'))).toEqual(['open', 'open', 'open']);
    expect(states(item('superseded', 'Where does a gift card refund go?', FILE))).toEqual(['open', 'open', 'open']);
  });

  it('narrows the documents to a file or a folder', () => {
    expect(openGaps([returns], [], config, ['docs/specs'])).toHaveLength(3);
    expect(openGaps([returns], [], config, ['docs/adr'])).toEqual([]);
  });
});
