import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Overview } from './overview.js';

/** The stylesheet and the script of the page, shipped beside dist in the package. */
const ASSETS = fileURLToPath(new URL('../../ui/', import.meta.url));

export interface Assets {
  style: string;
  script: string;
}

export async function readAssets(dir = ASSETS): Promise<Assets> {
  const [style, script] = await Promise.all([
    readFile(join(dir, 'ui.css'), 'utf8'),
    readFile(join(dir, 'ui.js'), 'utf8'),
  ]);
  return { style, script };
}

const SEARCH = 'Search';

function hash(source: string): string {
  return `'sha256-${createHash('sha256').update(source, 'utf8').digest('base64')}'`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function inertJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/**
 * The Content-Security-Policy of the page. Only the inlined stylesheet and script may run, and only the live page may
 * call back to the server it came from.
 */
export function contentSecurityPolicy({ style, script }: Assets, live: boolean): string {
  return [
    "default-src 'none'",
    `style-src ${hash(style)}`,
    `script-src ${hash(script)}`,
    `connect-src ${live ? "'self'" : "'none'"}`,
    "img-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    ...(live ? ["frame-ancestors 'none'"] : []),
  ].join('; ');
}

/** The whole page in one document, with the data it shows inlined. Only the live page carries the token. */
export function renderPage(overview: Overview, assets: Assets, token?: string): string {
  const live = token !== undefined;
  const title = `${overview.repo} decisions`;
  const csp = escapeHtml(contentSecurityPolicy(assets, false));
  const policy = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${live ? `<meta name="notmycall-token" content="${escapeHtml(token)}">` : policy}
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${assets.style}</style>
</head>
<body>
<header class="top">
<div class="wrap bar">
<div class="brand"><strong>notmycall</strong><span id="repo">${escapeHtml(overview.repo)}</span></div>
<label class="search">
<input id="search" type="search" placeholder="${SEARCH}" aria-label="${SEARCH}" autocomplete="off">
<kbd aria-hidden="true">/</kbd>
</label>
<div class="who" id="who"></div>
</div>
</header>
<main class="wrap" id="main"></main>
<footer class="wrap keys">
<span><kbd>/</kbd> search</span><span><kbd>j</kbd><kbd>k</kbd> move</span>
<span><kbd>enter</kbd> open</span><span><kbd>esc</kbd> close</span>
</footer>
<div class="status" id="status" role="status" aria-live="polite" hidden></div>
<script type="application/json" id="notmycall-data">${inertJson(overview)}</script>
<script>${assets.script}</script>
</body>
</html>
`;
}
