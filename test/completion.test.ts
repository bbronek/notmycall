import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { documentLine, undocumented } from '../src/completion.js';
import { createRepo } from './git-repo.js';
import { decision } from './history/decision.js';

const ID = '2027-03-02-return-fee';
const SPEC = 'docs/specs/returns.md';
const FILE = `decisions/2027/03/${ID}.md`;

describe('undocumented', () => {
  let repo: ReturnType<typeof createRepo>;
  let root: string;

  beforeEach(() => {
    repo = createRepo();
    root = repo.git('rev-parse', '--show-toplevel').trim();
  });

  afterEach(() => repo.remove());

  const isOpen = (document: string, id = ID) => {
    repo.write(SPEC, document);
    return undocumented(root, [decision(id, { origin: `${SPEC}#fees` })]).length === 1;
  };

  it('lists an answer until its document has the id or a link to the file', () => {
    expect(isOpen('# Returns\n')).toBe(true);
    expect(isOpen(`The customer pays (${ID}).\n`)).toBe(false);
    expect(isOpen(`[The customer pays](../../${FILE}).\n`)).toBe(false);
  });

  it('takes no longer id for the id, and no plain word for an id that a person chose', () => {
    expect(isOpen(`See ${ID}-2 and x-${ID}.\n`)).toBe(true);
    expect(isOpen('The return-fee is new.\n', 'return-fee')).toBe(true);
    expect(isOpen('See [why](../../decisions/return-fee.md).\n', 'return-fee')).toBe(false);
  });

  it('lists an answer whose document is gone, and none that waits, is replaced, is closed or has no document', () => {
    const origin = 'docs/specs/gone.md';
    const open = decision(ID, { origin });
    const others = [
      decision(ID, { origin, status: 'assumed' }),
      decision(ID, { origin, status: 'superseded' }),
      decision(ID, { origin, documented: true }),
      decision(ID),
    ];

    expect(undocumented(root, [open, ...others])).toEqual([open]);
  });
});

describe('documentLine', () => {
  it('writes the question and the answer on one line, with a link that works from the document', () => {
    const answered = decision(ID, {
      question: 'Who pays the label?',
      decision: 'The customer,\nunless it is damaged.',
      origin: `${SPEC}:12`,
      file: FILE,
    });

    expect(documentLine(answered)).toBe(
      `- Who pays the label? The customer, unless it is damaged. ([${ID}](../../${FILE}))`,
    );
  });
});
