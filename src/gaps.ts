import { type Block, plain, type Section } from './markdown.js';
import type { SourceDocument } from './sources.js';

export type GapMarker = 'clarification' | 'tbd' | 'todo' | 'question' | 'proposed';

/** Something a document leaves open. */
export interface Gap {
  file: string;
  line: number;
  /** The heading it stands under; absent above the first one. */
  heading?: string;
  marker: GapMarker;
  text: string;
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

/** Every place where a document says that something is not decided yet. */
export function gapsIn(document: SourceDocument): Gap[] {
  const { file, source } = document;
  if (source === 'adr') {
    if (document.state === 'proposed') {
      return [{ file, line: document.statusLine, marker: 'proposed', text: document.title }];
    }
    if (document.state !== 'accepted') return [];
  }
  return document.document.sections.flatMap((section) => {
    const heading = section.heading === '' ? undefined : section.heading;
    const blocks = underQuestions(section) ? openQuestions(section) : section.blocks;
    return blocks.flatMap((block) =>
      openIn(section, block).map(({ marker, text }) => ({ file, line: block.line, heading, marker, text })),
    );
  });
}
