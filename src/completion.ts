import { posix } from 'node:path';
import { parseOrigin, readDocument } from './origin.js';
import type { Decision } from './types.js';

const DATED_ID = /^\d{4}-\d{2}-\d{2}-/;

/** True when a document has the id of the decision, or, for an id that may be plain words, a link to its file. */
export function mentions(markdown: string, id: string): boolean {
  const named = DATED_ID.test(id) ? id : `${id}.md`;
  const literal = named.replace(/[^\w-]/g, '\\$&');
  return new RegExp(`(?<![\\w-])${literal}(?![\\w-])`).test(markdown);
}

/** The answers that the document they complete does not say yet, unless a person closed that. */
export function undocumented(root: string, decisions: Decision[]): Decision[] {
  const texts = new Map<string, string>();
  return decisions.filter(({ id, status, origin, documented }) => {
    if (status !== 'decided' || origin === undefined || documented) return false;
    const { file } = parseOrigin(origin);
    const text = texts.get(file) ?? readDocument(root, file) ?? '';
    texts.set(file, text);
    return !mentions(text, id);
  });
}

/** A line that says the answer in its document, with a link to the decision. */
export function documentLine({ id, question, decision, origin, file }: Decision): string {
  const from = posix.dirname(parseOrigin(origin ?? '').file);
  const said = `${question} ${decision}`.replace(/\s+/g, ' ').trim();
  return `- ${said} ([${id}](${posix.relative(from, file ?? '')}))`;
}
