import { DEFAULTS } from './defaults.js';
import type { Decision, Related, RouteQuery, Ticket } from './types.js';
import { posixPath } from './values.js';

export interface SearchQuery extends RouteQuery {
  text: string;
  area?: string;
  minSharedTokens: number;
  includeSuperseded?: boolean;
  now: Date;
}

interface Candidate {
  related: Omit<Related, 'score'>;
  text: string;
  kind?: string;
  areas: string[];
  paths: string[];
  at: string;
}

const STOP_WORDS = new Set(DEFAULTS.search.stopWords);
const PLAIN_WORDS = new Set(DEFAULTS.sources.plainWords);
const SUFFIXES = [...DEFAULTS.search.suffixes].sort((a, b) => b.length - a.length);

export function tokenize(text: string): string[] {
  const words = text
    .normalize('NFC')
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word !== '' && !STOP_WORDS.has(word));
  return [...new Set(words.map(stem))];
}

function stem(word: string): string {
  const suffix = SUFFIXES.find((ending) => word.length > ending.length && word.endsWith(ending));
  return suffix === undefined ? word : word.slice(0, -suffix.length);
}

/** The words of a text that say what it is about, in a form that inflection changes less than in `tokenize`. */
export function topicWords(...texts: string[]): Set<string> {
  const isPlain = (word: string) => PLAIN_WORDS.has(word.toLowerCase().replace(/[^a-z]/g, ''));
  const words = texts.join(' ').split(/[\s/]+/).filter((word) => !isPlain(word));
  return new Set(tokenize(words.join(' ')).map(root));
}

function root(word: string): string {
  return word.replace(/([^aeiou])\1$/, '$1').replace(/e$/, '').replace(/(?<=..)y$/, 'i');
}

export function foundDecision(decision: Decision, today: string): Related {
  const { id, status, question, note, origin, decidedBy, decidedAt, file, reviewAfter } = decision;
  const reviewDue = reviewAfter !== undefined && reviewAfter < today;
  return {
    id,
    state: status,
    question,
    decision: decision.decision,
    note,
    origin,
    decidedBy,
    decidedAt,
    file,
    reviewDue,
    score: 0,
  };
}

export function foundTicket({ id, question, origin }: Ticket): Related {
  return { id, state: 'open', question, origin, score: 0 };
}

function candidate(item: Decision | Ticket, today: string): Candidate {
  if ('status' in item) {
    return {
      related: foundDecision(item, today),
      text: [item.title, item.question, item.decision, item.note].join(' '),
      kind: item.kind,
      areas: item.areas ?? [],
      paths: item.paths ?? [],
      at: item.decidedAt,
    };
  }
  return {
    related: foundTicket(item),
    text: [item.title, item.question].join(' '),
    kind: item.kind,
    areas: item.area === undefined ? [] : [item.area],
    paths: item.paths ?? [],
    at: item.askedAt,
  };
}

export function findRelated(items: ReadonlyArray<Decision | Ticket>, query: SearchQuery, limit: number): Related[] {
  const { sameAreaScore, sameKindScore, samePathScore } = DEFAULTS.search;
  const today = query.now.toISOString().slice(0, 10);
  const words = new Set(tokenize(query.text));
  const paths = new Set(query.paths?.map(posixPath));
  const ranked = items.flatMap((item) => {
    if ('status' in item && item.status === 'superseded' && !query.includeSuperseded) return [];
    const found = candidate(item, today);
    const shared = tokenize(found.text).filter((word) => words.has(word)).length;
    const sameKind = query.kind !== undefined && found.kind === query.kind;
    const sameArea = query.area !== undefined && found.areas.includes(query.area);
    if (shared < query.minSharedTokens && !(sameKind && sameArea)) return [];
    const equalPaths = new Set(found.paths.map(posixPath).filter((path) => paths.has(path))).size;
    const score =
      shared + (sameKind ? sameKindScore : 0) + (sameArea ? sameAreaScore : 0) + equalPaths * samePathScore;
    return [{ related: { ...found.related, score }, time: Date.parse(found.at) || 0 }];
  });
  ranked.sort((a, b) => b.related.score - a.related.score || b.time - a.time);
  return ranked.slice(0, limit).map(({ related }) => related);
}
