import { DEFAULTS } from './defaults.js';
import { git } from './git.js';
import { findSources, type SourceQuery } from './passages.js';
import { findSecret } from './secrets.js';
import { readSources, type SourceDocument } from './sources.js';
import type { Config, DecideSource, FoundSource, Ticket } from './types.js';

/** The documents that the config names, or undefined when it names none. */
export function sourceDocuments(root: string, { sources }: Config): SourceDocument[] | undefined {
  return sources && readSources(root, sources).documents;
}

/** Gives each passage without a date of its own the day git last recorded a change of its file, where git knows one. */
export async function dated(root: string, found: FoundSource[]): Promise<FoundSource[]> {
  const undated = new Set(found.filter(({ date }) => date === undefined).map(({ file }) => file));
  const { dateTimeoutMs } = DEFAULTS.sources;
  const days = await Promise.all(
    [...undated].map(async (file) => {
      const day = await git(['log', '-1', '--format=%as', '--', file], root, dateTimeoutMs).catch(() => '');
      return [file, day.trim() || undefined] as const;
    }),
  );
  const changed = new Map(days);
  return found.map((source) => ({ ...source, date: source.date ?? changed.get(source.file) }));
}

export async function consult(
  root: string,
  documents: SourceDocument[],
  query: SourceQuery,
  limit: number,
): Promise<FoundSource[]> {
  return dated(root, findSources(documents, query, limit));
}

/** A passage as results and requests carry it. */
export function sourceFields(found: FoundSource): DecideSource {
  const { source, state, file, title, heading, line, date, amendedBy, excerpt, match } = found;
  return { source, state, file, title, heading, line, date, amended_by: amendedBy, excerpt, match };
}

/** What the documents say about the question of an agent decider, without any passage that looks like it holds a secret. */
export async function sourcesForAgent(
  root: string,
  documents: SourceDocument[] | undefined,
  { question, title, paths }: Ticket,
): Promise<DecideSource[]> {
  if (documents === undefined) return [];
  const query = { text: [title, question].join(' '), paths, settledOnly: false };
  const found = findSources(documents, query, DEFAULTS.sources.agentLimit);
  const safe = found.filter((source) => findSecret(Object.values(source).join('\n')) === undefined);
  return (await dated(root, safe)).map(sourceFields);
}
