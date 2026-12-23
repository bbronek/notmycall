import { posix } from 'node:path';
import { parseOrigin, readDocument } from './origin.js';
import type { Decision } from './types.js';

const DATED_ID = /^\d{4}-\d{2}-\d{2}-/;

export function mentions(markdown: string, id: string): boolean {
  const named = DATED_ID.test(id) ? id : `${id}.md`;
  const literal = named.replace(/[^\w-]/g, '\\$&');
  return new RegExp(`(?<![\\w-])${literal}(?![\\w-])`).test(markdown);
}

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

export function documentLine({ id, question, decision, origin, file }: Decision): string {
  const from = posix.dirname(parseOrigin(origin ?? '').file);
  const said = `${question} ${decision}`.replace(/\s+/g, ' ').trim();
  return `- ${said} ([${id}](${posix.relative(from, file ?? '')}))`;
}
