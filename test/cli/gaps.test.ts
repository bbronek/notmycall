import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import { buildPackage, cliRepo } from './binary.js';

const TEAM = 'people:\n  priya: {}\n  alex: { email: alex@example.com }\ndefault: priya\n';
const SPEC = 'docs/specs/returns.md';

describe('notmycall gaps', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => repo.remove());

  const gaps = (...args: string[]) => binary.run(repo.root, ['gaps', ...args]);

  it('prints each gap with who decides it, without the control characters of the document', () => {
    repo = cliRepo(`${TEAM}sources:\n  specs: [docs/specs/*.md]\n`);
    repo.write(SPEC, '# Returns\n\n## Open questions\n\n- Who pays the \u001b[31mlabel?\n');

    expect(gaps(SPEC)).toEqual({
      status: 0,
      stdout:
        `${SPEC}:5   ${text('cli.gap_question')}   ${text('cli.gap_open')}\nOpen questions > Who pays the  [31mlabel?\n` +
        `${text('cli.who_route', { person: 'priya', because: 'nothing claims this, so it goes to the default' })}\n`,
      stderr: '',
    });
    expect(gaps('docs/adr').stdout).toBe(`${text('cli.gaps_none')}\n`);
    expect(gaps('../elsewhere')).toMatchObject({ status: 2 });
  });

  it('says how to name the documents when the config names none, and still lists answers without a document', () => {
    repo = cliRepo(TEAM);
    repo.write(SPEC, '# Returns\n');
    const none = text('cli.gaps_no_sources', { file: 'NOTMYCALL.yml', bin: 'notmycall' });
    expect(gaps().stdout).toBe(`${none}\n`);

    const asked = binary.run(repo.root, ['ask', 'Who pays the label?', '--recommend', 'Customer', '--origin', SPEC]).stdout;
    const id = /(\d{4}-\d{2}-\d{2}-[\w-]+)\.md/.exec(asked)![1]!;
    binary.run(repo.root, ['answer', id, 'The customer', '--as', 'priya']);

    expect(gaps().stdout).toMatch(`${none}\n\n${text('cli.undocumented')}\n\n${SPEC}   ${id}\n`);
  });
});
