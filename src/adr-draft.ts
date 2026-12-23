import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import picomatch from 'picomatch';
import { stringify } from 'yaml';
import { BIN, CONFIG_FILE } from './names.js';
import { type Adr, readSources } from './sources.js';
import { refuseLinkOut } from './state.js';
import { text } from './texts.js';
import { type Config, type Decision, NotMyCallError } from './types.js';

type Style = 'adr-tools' | 'madr' | 'madr-list';

interface Draft {
  /** Relative to the repo root. */
  file: string;
  markdown: string;
}

const NUMBER = /^(?:adr[-_])?(\d+)(?=[-_.])/i;
const DATE_PREFIX = /^\d{4}-\d{2}-\d{2}-/;
const DEFAULT_DIGITS = 4;

const numberOf = (name: string) => NUMBER.exec(name)?.[1];
const order = ({ file }: Adr) => Number(numberOf(posix.basename(file)) ?? -1);

function styleOf({ document, decision }: Adr): Style {
  if (document.frontmatter?.status !== undefined) return 'madr';
  if (!/outcome/i.test(decision?.heading ?? '')) return 'adr-tools';
  const [head] = document.sections.filter(({ level }) => level === 1);
  return head?.blocks.some(({ text: words }) => /^[-*+]\s+(?:status|date)\s*:/i.test(words)) ? 'madr-list' : 'madr';
}

/** Text that someone else wrote, so that no line of it opens a section of the ADR. */
const inner = (words: string) => words.trim().replace(/^(\s*)(#|-{3,}|={3,})/gm, '$1\\$2');
const oneLine = (words: string) => words.replace(/\s+/g, ' ').trim();
const bullets = (items: string[]) => items.map((item) => `* ${oneLine(item)}`).join('\n');

function render(style: Style, number: string | undefined, folder: string, decision: Decision): string {
  const { id, title, question, context, options = [], chosen, note, decidedBy, file = '' } = decision;
  const date = decision.decidedAt.slice(0, 10);
  const heading = oneLine(title ?? question);
  const link = `[${id}](${posix.relative(folder, file)})`;
  const recorded = text('adr.recorded', { person: decidedBy, date, link });
  const why = [inner(question), context && inner(context)];
  const answer = inner(decision.decision);
  const more = note && inner(note);
  if (style === 'adr-tools') {
    const considered = options.length === 0 ? undefined : `${text('adr.considered')}\n\n${bullets(options)}`;
    return [
      `# ${number === undefined ? '' : `${Number(number)}. `}${heading}`,
      `Date: ${date}`,
      '## Status',
      'Proposed',
      '## Context',
      ...why,
      considered,
      '## Decision',
      answer,
      more,
      recorded,
      '## Consequences',
      text('adr.consequences'),
    ]
      .filter(Boolean)
      .join('\n\n');
  }
  const fields = { status: 'proposed', date, 'decision-makers': decidedBy };
  const outcome = chosen === undefined ? answer : `Chosen option: "${oneLine(decision.decision)}".`;
  return [
    ...(style === 'madr' ? [`---\n${stringify(fields)}---`] : []),
    `# ${heading}`,
    ...(style === 'madr-list' ? [bullets(['Status: proposed', `Deciders: ${decidedBy}`, `Date: ${date}`])] : []),
    '## Context and Problem Statement',
    ...why,
    ...(options.length === 0 ? [] : ['## Considered Options', bullets(options)]),
    '## Decision Outcome',
    outcome,
    more,
    recorded,
    '### Consequences',
    text('adr.consequences'),
  ]
    .filter(Boolean)
    .join('\n\n');
}

function folderFor(root: string, { sources, source }: Config): { folder: string; newest?: Adr; adrs: Adr[] } {
  const globs = sources?.adrs ?? [];
  const [first] = globs;
  if (first === undefined) throw new NotMyCallError(text('adr.no_folder', { file: source ?? CONFIG_FILE, bin: BIN }));
  const { documents } = readSources(root, { adrs: globs, specs: [] });
  const adrs = documents.filter((document): document is Adr => document.source === 'adr');
  const newest = adrs.toSorted((a, b) => order(b) - order(a))[0];
  if (newest) return { folder: posix.dirname(newest.file), newest, adrs };
  const { base } = picomatch.scan(first);
  return { folder: base === '' ? '.' : base, adrs };
}

/** A new ADR that says what a decision says, in the format of the ADRs the repo has, for a person to finish. */
export function draftAdr(root: string, config: Config, decision: Decision): Draft {
  const { id, status } = decision;
  if (status !== 'decided') throw new NotMyCallError(text('adr.not_decided', { id }));
  const { folder, newest, adrs } = folderFor(root, config);
  const existing = adrs.find(({ document }) =>
    document.sections.some(({ blocks }) => blocks.some(({ text: words }) => words.includes(`[${id}](`))),
  );
  if (existing) throw new NotMyCallError(text('adr.exists', { id, file: existing.file }));
  refuseLinkOut(root, join(root, folder));
  const names = newest === undefined ? [] : readdirSync(join(root, folder));
  const numbers = names.flatMap((name) => numberOf(name) ?? []);
  const plain = newest !== undefined && numbers.length === 0;
  const digits = Math.max(...(numbers.length > 0 ? numbers.map(({ length }) => length) : [DEFAULT_DIGITS]));
  const number = plain ? undefined : String(Math.max(0, ...numbers.map(Number)) + 1).padStart(digits, '0');
  const slug = id.replace(DATE_PREFIX, '');
  const file = posix.join(folder, `${number === undefined ? '' : `${number}-`}${slug}.md`);
  const markdown = `${render(newest ? styleOf(newest) : 'adr-tools', number, folder, decision)}\n`;
  return { file, markdown };
}

export function writeDraft(root: string, { file, markdown }: Draft): void {
  const path = join(root, file);
  refuseLinkOut(root, path);
  mkdirSync(dirname(path), { recursive: true });
  try {
    writeFileSync(path, markdown, { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new NotMyCallError(text('adr.file_exists', { file }));
  }
}
