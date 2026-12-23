import { readFileSync, statSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { DEFAULTS } from './defaults.js';
import { anchor, type Markdown, readMarkdown, type Section } from './markdown.js';
import { isFileInside } from './sources.js';
import { text } from './texts.js';
import { posixPath } from './values.js';

/** The place in a document that a question completes, as `docs/spec.md`, `docs/spec.md#refunds` or `docs/spec.md:41`. */
export interface Origin {
  /** Relative to the repo root. */
  file: string;
  /** The anchor of a heading. */
  heading?: string;
  /** Counted from 1, as the document was when the question was asked. */
  line?: number;
}

export function parseOrigin(origin: string): Origin {
  const written = posixPath(origin.trim());
  const [, path = written, line] = /^(.*?)(?:#L|:)(\d{1,7})$/.exec(written) ?? [];
  if (line !== undefined) return { file: posix.normalize(path), line: Number(line) };
  const hash = written.indexOf('#');
  if (hash === -1) return { file: posix.normalize(written) };
  return { file: posix.normalize(written.slice(0, hash)), heading: anchor(written.slice(hash + 1)) };
}

export function formatOrigin({ file, heading, line }: Origin): string {
  if (line !== undefined) return `${file}:${line}`;
  return heading === undefined ? file : `${file}#${heading}`;
}

export function sectionAt({ sections }: Markdown, { heading, line }: Origin): Section | undefined {
  if (heading !== undefined) return sections.find((section) => anchor(section.heading) === heading);
  return line === undefined ? undefined : sections.findLast((section) => section.line <= line);
}

/** The text of a document, or undefined when the repo has no such file or a link takes it out of the repo. */
export function readDocument(root: string, file: string): string | undefined {
  if (posix.isAbsolute(file) || win32.parse(file).root !== '' || !isFileInside(root, file)) return undefined;
  const path = join(root, ...file.split('/'));
  return statSync(path).size > DEFAULTS.sources.maxBytes ? undefined : readFileSync(path, 'utf8');
}

/** The origin as a decision file keeps it, or what is wrong with it. */
export function checkOrigin(root: string, given: string): { origin: string } | { problem: string } {
  const origin = parseOrigin(given);
  const { file, heading, line } = origin;
  const markdown = readDocument(root, file);
  if (markdown === undefined) return { problem: text('ask.origin_missing', { file }) };
  const document = readMarkdown(markdown);
  if (heading !== undefined && sectionAt(document, origin) === undefined) {
    return { problem: text('ask.origin_heading', { file, heading }) };
  }
  if (line !== undefined && (line < 1 || line > document.lines)) {
    return { problem: text('ask.origin_line', { file, line, lines: document.lines }) };
  }
  return { origin: formatOrigin(origin) };
}
