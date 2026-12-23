import { mentions } from './completion.js';
import { DEFAULTS } from './defaults.js';
import { repoPath, within } from './history.js';
import { anchor, type Block, excerpt, plain, type Section } from './markdown.js';
import { type Origin, parseOrigin } from './origin.js';
import { resolveRoute } from './routing.js';
import { topicWords } from './search.js';
import type { SourceDocument } from './sources.js';
import type { Config, Related } from './types.js';

export type GapMarker = 'clarification' | 'tbd' | 'todo' | 'question' | 'proposed';

/** Something a document leaves open. */
export interface Gap {
  file: string;
  line: number;
  /** The heading it stands under; absent above the first one. */
  heading?: string;
  marker: GapMarker;
  text: string;
  /** The paths that the passage names. */
  paths: string[];
}

export interface OpenGap extends Gap {
  /** Who would decide it, as a question about the paths it names, or about the document itself, is routed. */
  decider: string;
  because: string;
  state: 'open' | 'asked' | 'assumed' | 'answered';
  /** The questions and decisions about it. */
  related: Related[];
}

const CLARIFICATION = /\[needs clarification\s*:([^\]]+)\]/gi;
const MARKED = /(?<![\w-])(TBD|TODO)(?![\w-]| (?:apps?|items?|lists?)\b)/;
const INLINE_CODE = /`[^`]*`/g;
const OPEN_HEADING = /^(?:\d+[.)]?\s+)?(?:open|outstanding|unresolved|unanswered)\s+(?:questions?|issues?|points?)\b/i;
const ITEM = /^(?:[-*+]|\d{1,9}[.)])\s*/;
const CHECKED = /^\[x\]/i;
const STRUCK = /^~~.*~~\.?$/;
const NOTHING = /^(?:\[ \]\s*)?(?:none|nothing|n\/a|no open (?:questions?|issues?|points?))\b[^?]*$/i;
const ANSWERED = /(?:^|[\s(*_])(?:answer|answered|decision|decided|resolved|a)(?:\*\*|__)?\s*:/i;

const DECISION_ID = /\b\d{4}-\d{2}-\d{2}-[a-z0-9]/;

const underQuestions = ({ around, heading }: Section) => [...around, heading].some((name) => OPEN_HEADING.test(name));
const isAnswered = (words: string) => ANSWERED.test(words) || DECISION_ID.test(words);
const withoutMarker = (words: string) => words.replace(/^[\s:.,;()-]+/, '').trim();

function question(words: string): string | undefined {
  const asked = words.replace(ITEM, '');
  if (CHECKED.test(asked) || STRUCK.test(asked) || NOTHING.test(plain(asked)) || isAnswered(asked)) return undefined;
  return plain(asked.replace(/^\[ \]\s*/, '')) || undefined;
}

function markedIn(block: Block): Array<{ marker: GapMarker; text: string }> {
  const prose = block.text.replace(INLINE_CODE, (code) => (/clarification|TBD|TODO/i.test(code) ? '' : code));
  const clarifications = [...prose.matchAll(CLARIFICATION)].map(([, words = '']) => plain(words)).filter(Boolean);
  if (clarifications.length > 0) return clarifications.map((text) => ({ marker: 'clarification', text }));
  const [, word] = MARKED.exec(prose) ?? [];
  if (word === undefined) return [];
  const words = plain(prose.replace(ITEM, ''));
  const after = withoutMarker(words.slice(words.indexOf(word) + word.length));
  return [{ marker: word === 'TBD' ? 'tbd' : 'todo', text: after.includes(' ') ? after : words }];
}

/** What a block of a section leaves open. */
export function openIn(section: Section, block: Block): Array<{ marker: GapMarker; text: string }> {
  const marked = markedIn(block);
  if (marked.length > 0) return marked;
  if (!underQuestions(section)) return [];
  const asked = question(block.text);
  return asked === undefined ? [] : [{ marker: 'question', text: asked }];
}

function openQuestions(section: Section): Block[] {
  const items = section.blocks.filter(({ listItem }) => listItem);
  if (items.length > 0) return items;
  if (OPEN_HEADING.test(section.heading) || section.blocks.length === 0) return section.blocks;
  const answered = section.blocks.some(({ text }) => isAnswered(text));
  return answered ? [] : [{ line: section.line, text: section.heading, listItem: false }];
}

const wordsOf = ({ document }: SourceDocument) =>
  document.sections.flatMap(({ blocks }) => blocks.map((block) => block.text)).join('\n');

/** Every place where a document says that something is not decided yet. */
export function gapsIn(document: SourceDocument): Gap[] {
  const { file, source } = document;
  if (source === 'adr') {
    if (document.state === 'proposed') {
      const { statusLine: line, title: text } = document;
      const paths = pathsIn(wordsOf(document));
      return [{ file, line, marker: 'proposed', text, paths }];
    }
    if (document.state !== 'accepted') return [];
  }
  return document.document.sections.flatMap((section) => {
    const heading = section.heading === '' ? undefined : section.heading;
    const blocks = underQuestions(section) ? openQuestions(section) : section.blocks;
    return blocks.flatMap((block) =>
      openIn(section, block).map(({ marker, text }) => {
        return { file, line: block.line, heading, marker, text: excerpt(text), paths: pathsIn(block.text) };
      }),
    );
  });
}

/** The paths with a folder in them that a text names. */
export function pathsIn(text: string): string[] {
  return text
    .split(/[\s`"'()[\]<>,;]+/)
    .filter((word) => word.includes('/') && !word.startsWith('/') && !word.includes('://'))
    .map((word) => repoPath(word.replace(/(?:\/\*+)+(?:\.\w+)?$|[.:!?]+$/g, '')))
    .filter((path) => path.includes('/'));
}

function covers({ file, heading, line }: Origin, gap: Gap): boolean {
  if (file !== gap.file) return false;
  if (line !== undefined) return line === gap.line;
  return heading === undefined || heading === anchor(gap.heading ?? '');
}

/** True when the item is about the gap: its origin names this gap and no other, or it shares enough words with it. */
function isAbout({ question, origin }: Related, gap: Gap, gaps: Gap[]): boolean {
  const place = origin === undefined ? undefined : parseOrigin(origin);
  if (place && covers(place, gap) && gaps.filter((other) => covers(place, other)).length === 1) return true;
  const { near, elsewhere } = DEFAULTS.sources.gaps;
  const { minMatch, minSharedWords } = place?.file === gap.file ? near : elsewhere;
  const words = topicWords(gap.text);
  const asked = topicWords(question);
  const shared = [...words].filter((word) => asked.has(word)).length;
  return shared >= minSharedWords && shared / words.size >= minMatch;
}

const STATES = [
  ['decided', 'answered'],
  ['assumed', 'assumed'],
  ['open', 'asked'],
] as const;

/** The gaps of the documents in these paths, with who would decide each and what was asked about it already. */
export function openGaps(documents: SourceDocument[], items: Related[], config: Config, paths: string[] = []): OpenGap[] {
  const folders = paths.map(repoPath);
  const wanted = ({ file }: SourceDocument) => folders.length === 0 || folders.some((path) => within(path, file));
  return documents.filter(wanted).flatMap((document) => {
    const gaps = gapsIn(document);
    const drafted = document.source === 'adr' && document.state === 'proposed' ? wordsOf(document) : '';
    const about = (item: Related, gap: Gap) => isAbout(item, gap, gaps) || mentions(drafted, item.id);
    return gaps.map((gap): OpenGap => {
      const { decider, because } = resolveRoute(config, { paths: gap.paths.length > 0 ? gap.paths : [gap.file] });
      const related = items.filter((item) => item.state !== 'superseded' && about(item, gap));
      const state = STATES.find(([found]) => related.some((item) => item.state === found))?.[1] ?? 'open';
      return { ...gap, decider: decider.key, because, state, related };
    });
  });
}
