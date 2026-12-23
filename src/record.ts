import { DEFAULTS } from './defaults.js';
import { PRIORITIES } from './types.js';
import type { Decision, DecisionStatus, DecisionVia } from './types.js';

export const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
export const KIND_PATTERN = /^[a-z0-9-]+$/;

export const STATUSES: readonly DecisionStatus[] = ['assumed', 'decided', 'superseded'];
export const VIAS: readonly DecisionVia[] = [
  'slack-reaction',
  'slack-reply',
  'inbox',
  'chat',
  'agent',
  'file',
  'agent-decider',
  'source',
];
export const FOLLOW_UPS = ['open', 'done'] as const;

const STOP_WORDS = new Set(DEFAULTS.search.stopWords);
const FOLDED: Record<string, string> = {
  æ: 'ae',
  ð: 'd',
  đ: 'd',
  ħ: 'h',
  ı: 'i',
  ł: 'l',
  ø: 'o',
  œ: 'oe',
  ß: 'ss',
  þ: 'th',
};

const UNKNOWN_KEYS = Symbol('frontmatter keys this version does not know');
const UNKNOWN_VIA = Symbol('a via this version does not know');

export type ParsedDecision = Decision & { [UNKNOWN_KEYS]?: Record<string, unknown>; [UNKNOWN_VIA]?: string };

function knownFields(decision: Decision): Record<string, unknown> {
  return {
    id: decision.id,
    status: decision.status,
    title: decision.title,
    question: decision.question,
    decision: decision.decision,
    note: decision.note,
    decided_by: decision.decidedBy,
    accountable: decision.accountable,
    assumed_by: decision.assumedBy,
    reason: decision.reason,
    confidence: decision.confidence,
    model: decision.model,
    decided_at: decision.decidedAt,
    via: decision.via,
    awaiting: decision.awaiting,
    evidence: decision.evidence,
    kind: decision.kind,
    areas: decision.areas,
    paths: decision.paths,
    origin: decision.origin,
    documented: decision.documented,
    priority: decision.priority,
    asked_by: decision.askedBy,
    asked_at: decision.askedAt,
    options: decision.options,
    chosen_option: decision.chosen === undefined ? undefined : decision.chosen + 1,
    custom_answer: decision.customAnswer,
    assumed_option: decision.assumed === undefined ? undefined : decision.assumed + 1,
    overturned: decision.overturned,
    timed_out: decision.timedOut,
    follow_up: decision.followUp,
    review_after: decision.reviewAfter,
    supersedes: decision.supersedes,
    superseded_by: decision.supersededBy,
    context: decision.context,
  };
}

const BLANK: Decision = { ...DEFAULTS.handWritten, id: '', question: '', decision: '', decidedAt: '' };
const KNOWN = new Set(Object.keys(knownFields(BLANK)));

export function writtenVia(decision: ParsedDecision): string {
  return decision.via === DEFAULTS.handWritten.via ? (decision[UNKNOWN_VIA] ?? decision.via) : decision.via;
}

export function toFields(decision: ParsedDecision): Record<string, unknown> {
  const known = { ...knownFields(decision), via: writtenVia(decision) };
  const entries = [...Object.entries(known), ...Object.entries(decision[UNKNOWN_KEYS] ?? {})];
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
}

export function keepingUnknown(decision: ParsedDecision, previous: ParsedDecision | undefined): ParsedDecision {
  const kept: ParsedDecision = { ...decision };
  const keys = { ...previous?.[UNKNOWN_KEYS], ...decision[UNKNOWN_KEYS] };
  if (Object.keys(keys).length > 0) kept[UNKNOWN_KEYS] = keys;
  const via = decision[UNKNOWN_VIA] ?? previous?.[UNKNOWN_VIA];
  if (via !== undefined) kept[UNKNOWN_VIA] = via;
  return kept;
}

const string = (value: unknown) => (typeof value === 'string' ? value : undefined);
const scalar = (value: unknown) =>
  typeof value === 'number' || typeof value === 'boolean' ? String(value) : string(value);
const number = (value: unknown) => (typeof value === 'number' ? value : undefined);
const boolean = (value: unknown) => (typeof value === 'boolean' ? value : undefined);
const strings = (value: unknown) =>
  Array.isArray(value) && value.every((item) => typeof item === 'string') ? (value as string[]) : undefined;
const optionIndex = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value - 1 : undefined;
const oneOf = <T extends string>(values: readonly T[], value: unknown) =>
  values.find((candidate) => candidate === value);

export function toDecision(
  fields: Record<string, unknown>,
  id: string,
  file: string,
  modified: Date,
): ParsedDecision | undefined {
  const question = scalar(fields.question);
  const answer = scalar(fields.decision);
  if (question === undefined || answer === undefined) return undefined;
  const via = oneOf(VIAS, fields.via);
  const decision: Decision = {
    id,
    status: oneOf(STATUSES, fields.status) ?? DEFAULTS.handWritten.status,
    title: string(fields.title),
    question,
    decision: answer,
    options: strings(fields.options),
    chosen: optionIndex(fields.chosen_option),
    customAnswer: boolean(fields.custom_answer),
    assumed: optionIndex(fields.assumed_option),
    overturned: boolean(fields.overturned),
    timedOut: boolean(fields.timed_out),
    followUp: oneOf(FOLLOW_UPS, fields.follow_up),
    awaiting: string(fields.awaiting),
    context: string(fields.context),
    note: string(fields.note),
    kind: string(fields.kind),
    areas: strings(fields.areas),
    paths: strings(fields.paths),
    origin: string(fields.origin),
    documented: boolean(fields.documented),
    priority: oneOf(PRIORITIES, fields.priority),
    decidedBy: string(fields.decided_by) ?? DEFAULTS.handWritten.decidedBy,
    via: via ?? DEFAULTS.handWritten.via,
    accountable: string(fields.accountable),
    assumedBy: string(fields.assumed_by),
    reason: string(fields.reason),
    confidence: number(fields.confidence),
    model: string(fields.model),
    evidence: string(fields.evidence),
    askedBy: string(fields.asked_by),
    askedAt: string(fields.asked_at),
    decidedAt: string(fields.decided_at) ?? modified.toISOString(),
    reviewAfter: string(fields.review_after),
    supersedes: string(fields.supersedes),
    supersededBy: string(fields.superseded_by),
    file,
  };
  const defined = Object.entries(decision).filter(([, value]) => value !== undefined);
  const parsed: ParsedDecision = Object.fromEntries(defined) as Decision;
  const unknown = Object.entries(fields).filter(([key]) => !KNOWN.has(key));
  if (unknown.length > 0) parsed[UNKNOWN_KEYS] = Object.fromEntries(unknown);
  if (via === undefined && typeof fields.via === 'string') parsed[UNKNOWN_VIA] = fields.via;
  return parsed;
}

export function toArchiveFields(year: string, records: Record<string, unknown>[]): Record<string, unknown> {
  return { archive: Number(year), decisions: records };
}

export function archivedRecords(fields: Record<string, unknown> | undefined): Map<string, Record<string, unknown>> {
  const records = fields?.decisions;
  const found = new Map<string, Record<string, unknown>>();
  for (const record of Array.isArray(records) ? records : []) {
    const id: unknown = record?.id;
    if (typeof id === 'string' && ID_PATTERN.test(id) && !found.has(`${id}.md`)) found.set(`${id}.md`, record);
  }
  return found;
}

function slug(source: Pick<Decision, 'title' | 'question'>): string {
  const words = (source.title ?? source.question)
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]/g, (char) => FOLDED[char] ?? ' ')
    .split(' ')
    .filter(Boolean);
  const significant = source.title ? words : words.filter((word) => !STOP_WORDS.has(word));
  const { emptySlug, maxSlugLength, maxSlugWords } = DEFAULTS.ids;
  let kept = significant[0]?.slice(0, maxSlugLength) ?? emptySlug;
  for (const word of significant.slice(1, maxSlugWords)) {
    if (kept.length + 1 + word.length > maxSlugLength) break;
    kept += `-${word}`;
  }
  return kept;
}

export function candidateId(source: Pick<Decision, 'title' | 'question'>, now: Date, n: number): string {
  const base = `${now.toISOString().slice(0, 10)}-${slug(source)}`;
  return n === 1 ? base : `${base}-${n}`;
}
