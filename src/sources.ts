import { type Dirent, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import picomatch from 'picomatch';
import { DEFAULTS } from './defaults.js';
import { type Markdown, plain, readMarkdown, type Section } from './markdown.js';
import { isInside } from './state.js';
import { text } from './texts.js';
import type { AdrState, SourceGlobs } from './types.js';

export interface Adr {
  source: 'adr';
  file: string;
  title: string;
  state: AdrState;
  /** Where its status is written, or else its title. */
  statusLine: number;
  date?: string;
  amendedBy?: string;
  /** The section that holds what was decided. */
  decision?: Section;
  document: Markdown;
}

export interface Spec {
  source: 'spec';
  file: string;
  title: string;
  document: Markdown;
}

export type SourceDocument = Adr | Spec;

export interface SourceProblem {
  file: string;
  problem: string;
}

export interface Sources {
  documents: SourceDocument[];
  /** The documents that cannot be read as what the config says they are. */
  problems: SourceProblem[];
}

const SKIPPED_FOLDERS = new Set(['.git', 'node_modules']);
const NOT_AN_ADR = /^(?:readme|index)\.md$|(?:^|[-_.])template(?=[-_.])/i;
const NUMBERED = /^(?:adr[-\s]*)?\d+[.:)]?\s*(?:[-:]\s+)?(?=\S)/i;
const STATUS_HEADING = /^status$/i;
const DECISION_HEADING = /^(?:the )?decision(?: outcome| made| taken)?:?$/i;
const FIELD = /^(?:[-*+]\s+)?(status|date)\s*:\s*(.*)$/i;
const DAY = /\b\d{4}-\d{2}-\d{2}\b/;
const REPLACED = /\bsuper[sc]eded\b|\breplaced\b/i;
const AMENDED = /\bamended by:?\s+(.+?)\.?$/i;
const NOT_YET = /\bnot (?:yet )?(?:accepted|approved|decided)\b/i;
const STATES: Array<[AdrState, RegExp]> = [
  ['accepted', /\b(?:accepted|active|adopted|agreed|approved|decided|implemented)\b/i],
  ['proposed', /\b(?:draft|discussion|open|pending|proposal|proposed|review|rfc|wip)\b/i],
  ['rejected', /\b(?:abandoned|declined|rejected|withdrawn)\b/i],
  ['deprecated', /\b(?:deprecated|obsolete|retired)\b/i],
];

const matcher = (globs: string[]) => picomatch(globs, { dot: true, windows: false });

function baseOf(glob: string): string {
  const { base, glob: pattern } = picomatch.scan(glob);
  return pattern === '' ? posix.dirname(glob) : base || '.';
}

/** The folders the globs start from, without those inside another one. */
function startingFolders(globs: string[]): string[] {
  const bases = [...new Set(globs.map(baseOf))].sort();
  return bases.filter((base) => !bases.some((outer) => outer !== base && (outer === '.' || base.startsWith(`${outer}/`))));
}

function entriesOf(path: string): Dirent[] {
  try {
    return readdirSync(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

function insideRepo(root: string, path: string): boolean | undefined {
  try {
    return isInside(realpathSync.native(root), realpathSync.native(join(root, path)));
  } catch {
    return undefined;
  }
}

export function isFileInside(root: string, file: string): boolean {
  return insideRepo(root, file) === true && statSync(join(root, file)).isFile();
}

interface Found {
  files: string[];
  /** Links that lead out of the repo. */
  outside: string[];
}

/** The Markdown files under a folder. A link counts only when it leads to a file inside the repo. */
function markdownIn(root: string, folder: string, found: Found): void {
  for (const entry of entriesOf(join(root, folder))) {
    const file = posix.join(folder, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_FOLDERS.has(entry.name)) markdownIn(root, file, found);
    } else if (/\.md$/i.test(entry.name)) {
      if (entry.isFile()) found.files.push(file);
      else if (entry.isSymbolicLink()) {
        const inside = insideRepo(root, file);
        if (inside === false) found.outside.push(file);
        else if (inside && statSync(join(root, file)).isFile()) found.files.push(file);
      }
    }
  }
}

function matchingFiles(root: string, globs: string[]): Found {
  const found: Found = { files: [], outside: [] };
  for (const folder of startingFolders(globs)) {
    const inside = insideRepo(root, folder);
    if (inside) markdownIn(root, folder, found);
    else if (inside === false) found.outside.push(folder);
  }
  found.files.sort();
  return found;
}

function stateOf(status: string): AdrState | undefined {
  const words = plain(status);
  if (words.includes('|')) return undefined;
  if (REPLACED.test(words)) return 'superseded';
  if (NOT_YET.test(words)) return 'proposed';
  const found = STATES.flatMap(([state, pattern]) => {
    const index = words.search(pattern);
    return index === -1 ? [] : [{ state, index }];
  });
  return found.sort((a, b) => a.index - b.index)[0]?.state;
}

interface Field {
  value: string;
  line: number;
}

/** The status and the date of an ADR: in its frontmatter, in lines above the first section, or in a Status section. */
function fieldsOf({ frontmatter = {}, sections }: Markdown): { status?: Field; date?: Field; statusText: string[] } {
  const found: { status?: Field; date?: Field; statusText: string[] } = { statusText: [] };
  for (const name of ['status', 'date'] as const) {
    const value = frontmatter[name];
    if (typeof value === 'string' && value.trim() !== '') found[name] = { value, line: 1 };
  }
  const firstBelowTitle = sections.findIndex(({ level }) => level > 1);
  for (const { blocks } of sections.slice(0, firstBelowTitle === -1 ? undefined : firstBelowTitle)) {
    for (const { text: words, line } of blocks) {
      const [, name = '', value = ''] = FIELD.exec(plain(words)) ?? [];
      const field = name.toLowerCase();
      if ((field === 'status' || field === 'date') && value !== '') found[field] ??= { value, line };
    }
  }
  const section = sections.find(({ heading, blocks }) => STATUS_HEADING.test(heading) && blocks.length > 0);
  if (section) {
    found.statusText = section.blocks.map(({ text: words }) => plain(words));
    found.status ??= { value: found.statusText.join('\n'), line: section.blocks[0]!.line };
  }
  return found;
}

function decisionOf({ sections }: Markdown): Section | undefined {
  const index = sections.findIndex(({ heading }) => DECISION_HEADING.test(heading));
  const section = sections[index];
  if (section === undefined || section.blocks.length > 0) return section;
  const after = sections.slice(index + 1);
  const end = after.findIndex(({ level }) => level <= section.level);
  const blocks = after.slice(0, end === -1 ? undefined : end).flatMap((inner) => inner.blocks);
  return blocks.length === 0 ? undefined : { ...section, blocks };
}

export function isDecisionFile(frontmatter: Record<string, unknown> | undefined): boolean {
  if (frontmatter === undefined) return false;
  return (Object.hasOwn(frontmatter, 'question') && Object.hasOwn(frontmatter, 'decision')) || Array.isArray(frontmatter.decisions);
}

export function readAdr(markdown: string, file: string): { adr: Adr; problem?: string } {
  const document = readMarkdown(markdown);
  const { status, date, statusText } = fieldsOf(document);
  const decision = decisionOf(document);
  const title = document.title?.replace(NUMBERED, '');
  const state = status === undefined ? 'accepted' : stateOf(status.value);
  const amendedBy = statusText.flatMap((line) => AMENDED.exec(line)?.[1] ?? [])[0];
  let problem: string | undefined;
  if (document.frontmatter === undefined) problem = text('sources.adr_frontmatter');
  else if (title === undefined) problem = text('sources.adr_title');
  else if (state === undefined) problem = text('sources.adr_status', { value: JSON.stringify(status!.value) });
  else if (decision === undefined) problem = text('sources.adr_decision');
  const adr: Adr = {
    source: 'adr',
    file,
    title: title ?? posix.basename(file, '.md'),
    state: problem === undefined ? state! : 'unreadable',
    statusLine: status?.line ?? 1,
    date: date === undefined ? undefined : DAY.exec(date.value)?.[0],
    amendedBy,
    decision,
    document,
  };
  return problem === undefined ? { adr } : { adr, problem };
}

/** Every document the config names. A file that both lists match is an ADR, and a decision file is neither. */
export function readSources(root: string, { adrs, specs }: SourceGlobs): Sources {
  const isAdr = matcher(adrs);
  const isSpec = matcher(specs);
  const { files, outside } = matchingFiles(root, [...adrs, ...specs]);
  const problems: SourceProblem[] = outside.map((file) => ({ file, problem: text('sources.outside') }));
  const { maxBytes } = DEFAULTS.sources;
  const read = (file: string): SourceDocument | undefined => {
    const asAdr = isAdr(file);
    if (asAdr ? NOT_AN_ADR.test(posix.basename(file)) : !isSpec(file)) return undefined;
    const path = join(root, file);
    if (statSync(path).size > maxBytes) {
      problems.push({ file, problem: text('sources.too_large', { max: maxBytes / 1024 }) });
      return undefined;
    }
    const markdown = readFileSync(path, 'utf8');
    if (!asAdr) {
      const document = readMarkdown(markdown);
      if (isDecisionFile(document.frontmatter)) return undefined;
      return { source: 'spec', file, title: document.title ?? posix.basename(file, '.md'), document };
    }
    const { adr, problem } = readAdr(markdown, file);
    if (isDecisionFile(adr.document.frontmatter)) return undefined;
    if (problem !== undefined) problems.push({ file, problem });
    return adr;
  };
  const documents = files.flatMap((file) => read(file) ?? []);
  problems.sort((a, b) => (a.file < b.file ? -1 : 1));
  return { documents, problems };
}
