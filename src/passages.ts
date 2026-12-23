import { DEFAULTS } from './defaults.js';
import { openIn } from './gaps.js';
import { repoPath, within } from './history.js';
import { plain, type Section } from './markdown.js';
import { parseOrigin, sectionAt } from './origin.js';
import { topicWords } from './search.js';
import type { Adr, SourceDocument, Spec } from './sources.js';
import type { AdrState, FoundSource } from './types.js';

interface Passage {
  found: Omit<FoundSource, 'match' | 'excerpt'>;
  text: string;
  /** All the text that may name a path. */
  naming: string;
  words: Set<string>;
  /** The words of the passage itself, without those of its headings. */
  own: Set<string>;
  section?: Section;
}

export interface SourceQuery {
  text: string;
  paths?: string[];
  /** The place the question completes: its section is left out, since whoever asks says that it is silent. */
  origin?: string;
  /** True to return only what settles the question, as the ask-once guard needs. */
  settledOnly: boolean;
}

const NOT_CURRENT: readonly AdrState[] = ['deprecated', 'rejected', 'superseded'];
const SETTLED: readonly FoundSource['state'][] = ['accepted', 'current'];

function adrPassage(adr: Adr): Passage {
  const { source, file, title, state, date, amendedBy, decision, document } = adr;
  const blocks = document.sections.flatMap((section) => section.blocks);
  const naming = blocks.map((block) => block.text).join(' ');
  const words = topicWords(title, naming);
  const at = decision ?? { heading: undefined, line: 1, blocks };
  const text = at.blocks.map((block) => block.text).join(' ');
  return {
    found: { source, state: state as FoundSource['state'], file, title, heading: at.heading, line: at.line, date, amendedBy },
    text,
    naming,
    words,
    own: words,
  };
}

function specPassages({ source, file, title, document }: Spec): Passage[] {
  return document.sections.flatMap((section) => {
    const { heading, around, blocks } = section;
    const head = topicWords(title, ...around, heading);
    return blocks.map((block): Passage => {
      const own = topicWords(block.text);
      const state = openIn(section, block).length > 0 ? 'open' : 'current';
      return {
        found: { source, state, file, title, heading: heading || undefined, line: block.line },
        text: block.text,
        naming: block.text,
        words: new Set([...head, ...own]),
        own,
        section,
      };
    });
  });
}

function pathsIn(text: string): string[] {
  return text
    .split(/[\s`"'()[\]<>,;]+/)
    .filter((word) => word.includes('/') && !word.startsWith('/') && !word.includes('://'))
    .map((word) => repoPath(word.replace(/(?:\/\*+)+(?:\.\w+)?$|[.:!?]+$/g, '')))
    .filter((path) => path.includes('/'));
}

/** True when a text names a file or folder that is, holds or lies in one of the paths. */
function names(text: string, paths: string[]): boolean {
  return paths.length > 0 && pathsIn(text).some((named) => paths.some((path) => within(named, path) || within(path, named)));
}

function excerptOf(text: string): string {
  const words = plain(text);
  const max = DEFAULTS.sources.excerptMaxLength;
  if (words.length <= max) return words;
  const space = words.lastIndexOf(' ', max - 3);
  return `${words.slice(0, space > 0 ? space : max - 3)}...`;
}

function passagesOf(documents: SourceDocument[]): Passage[] {
  return documents.flatMap((document) => {
    if (document.source === 'spec') return specPassages(document);
    return NOT_CURRENT.includes(document.state) ? [] : [adrPassage(document)];
  });
}

function best(passages: Array<Passage & { match: number }>, limit: number): FoundSource[] {
  const taken = new Set<unknown>();
  const kept = passages
    .sort((a, b) => b.match - a.match || a.found.line - b.found.line)
    .filter((passage) => {
      const place = passage.section ?? passage;
      return !taken.has(place) && taken.add(place);
    });
  return kept
    .slice(0, limit)
    .map(({ found, text, match }) => ({ ...found, excerpt: excerptOf(text), match: Math.round(match * 100) / 100 }));
}

function namedBy(origin: string | undefined, documents: SourceDocument[]): (passage: Passage) => boolean {
  if (origin === undefined) return () => false;
  const place = parseOrigin(origin);
  const document = documents.find(({ file }) => file === place.file)?.document;
  const section = document && sectionAt(document, place);
  if (section === undefined) return () => false;
  return ({ found, section: own }) => (own === undefined ? found.file === place.file : own === section);
}

/**
 * The passages of the documents that share the topic of a question. `match` is the share of the question's words that a
 * passage has, where a word that few passages have counts for more. An ADR counts as one passage, since it is about one
 * choice; a specification counts block by block, and needs more of the words, since it is about many.
 */
export function findSources(documents: SourceDocument[], query: SourceQuery, limit: number): FoundSource[] {
  const { settledOnly, text } = query;
  const passages = passagesOf(documents);
  const holders = new Map<string, number>();
  for (const { own } of passages) for (const word of own) holders.set(word, (holders.get(word) ?? 0) + 1);
  const weight = (word: string) => Math.log(1 + passages.length / (1 + (holders.get(word) ?? 0)));
  const asked = [...topicWords(text)];
  const total = asked.reduce((sum, word) => sum + weight(word), 0);
  const { guard, find } = DEFAULTS.sources;
  const everyWordRare = asked.length > 0 && asked.every((word) => (holders.get(word) ?? 0) <= guard.maxHolders);
  const paths = (query.paths ?? []).map(repoPath);
  const isOrigin = namedBy(query.origin, documents);

  const enough = ({ found, words, own }: Passage, match: number): boolean => {
    const shared = asked.filter((word) => words.has(word));
    if (!settledOnly) return shared.length >= Math.min(find.minSharedWords, asked.length) && match >= find.minMatch;
    if (asked.length < guard.minSharedWords) return found.source === 'adr' && match === 1 && everyWordRare;
    if (shared.length < guard.minSharedWords) return false;
    if (found.source === 'adr') return match >= guard.minMatchAdr;
    if (own.size > guard.maxWords) return false;
    return match >= guard.minMatchSpec && shared.filter((word) => own.has(word)).length >= guard.minSharedWords;
  };
  const matching = passages.flatMap((passage) => {
    if (settledOnly && (!SETTLED.includes(passage.found.state) || isOrigin(passage))) return [];
    const shared = asked.reduce((sum, word) => sum + (passage.words.has(word) ? weight(word) : 0), 0);
    const match = total === 0 ? 0 : shared / total;
    if (enough(passage, match)) return [{ ...passage, match }];
    return !settledOnly && names(passage.naming, paths) ? [{ ...passage, match }] : [];
  });
  return best(matching, limit);
}

/** The passages that name one of the paths, for whoever asks why the code there is the way it is. */
export function sourcesNaming(documents: SourceDocument[], path: string, limit: number): FoundSource[] {
  const target = repoPath(path);
  if (target === '') return [];
  return best(
    passagesOf(documents).flatMap((passage) => (names(passage.naming, [target]) ? [{ ...passage, match: 1 }] : [])),
    limit,
  );
}
