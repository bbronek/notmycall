import { mkdir, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { findSecret } from '../secrets.js';
import type { Overview } from './overview.js';
import { type Assets, renderPage } from './page.js';

export const HIDDEN = '[hidden]';

function hide(text: string): string {
  let shown = '';
  let rest = text;
  for (let match = findSecret(rest); match !== undefined; match = findSecret(rest)) {
    shown += `${rest.slice(0, match.index)}${HIDDEN}`;
    rest = rest.slice(match.index + Math.max(match.length, 1));
  }
  return shown + rest;
}

/** Every text of the overview, with what the secret scan matches replaced, as `ask` would refuse it. */
function withoutSecrets<T>(value: T): T {
  if (typeof value === 'string') return hide(value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => withoutSecrets(item)) as T;
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutSecrets(item)])) as T;
  }
  return value;
}

/** Writes the page as one index.html that opens with no server, shows the data it holds and changes nothing. */
export async function writeSnapshot(folder: string, overview: Overview, assets: Assets): Promise<string> {
  const shown: Overview = { ...withoutSecrets(overview), me: undefined, readOnly: true };
  const file = join(folder, 'index.html');
  await mkdir(folder, { recursive: true });
  await writeFile(file, renderPage(shown, assets));
  return file.split(sep).join('/');
}
