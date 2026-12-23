import { FRONTMATTER, frontmatterOf } from './decisions.js';
import { DEFAULTS } from './defaults.js';

/** A paragraph, a list item with what is nested in it, or a row of a table, on one line of text. */
export interface Block {
  /** Counted from 1, in the whole file. */
  line: number;
  text: string;
  listItem: boolean;
}

export interface Section {
  /** Empty for the text above the first heading. */
  heading: string;
  /** 0 for the text above the first heading. */
  level: number;
  line: number;
  /** The headings around this one, the outermost first, without the title of the document. */
  around: string[];
  blocks: Block[];
}

export interface Markdown {
  /** Undefined when the frontmatter is not a YAML mapping. */
  frontmatter?: Record<string, unknown>;
  title?: string;
  sections: Section[];
  lines: number;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6})(?=[ \t]|$)/;
const UNDERLINE = /^ {0,3}(=+|-{2,})[ \t]*$/;
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)/;
const TABLE_RULE = /^[\s|:-]+$/;
const INDENTED = /^(?: {2}|\t)/;

function insideCode(line: string, index: number): boolean {
  return (line.slice(0, index).split('`').length - 1) % 2 === 1;
}

/** The start of a passage as plain text, cut at a word when it is long. */
export function excerpt(markdown: string): string {
  const words = plain(markdown);
  const max = DEFAULTS.sources.excerptMaxLength;
  if (words.length <= max) return words;
  const space = words.lastIndexOf(' ', max - 3);
  return `${words.slice(0, space > 0 ? space : max - 3)}...`;
}

/** The lines of a document with its fenced code and its comments emptied, so that every line keeps its number. */
function proseLines(markdown: string): string[] {
  let fence: string | undefined;
  let commented = false;
  return markdown.split(/\r?\n/).map((raw) => {
    if (fence !== undefined) {
      const closing = FENCE.exec(raw)?.[1];
      if (closing?.startsWith(fence) && raw.trim() === closing) fence = undefined;
      return '';
    }
    let line = raw;
    if (commented) {
      const end = line.indexOf('-->');
      if (end === -1) return '';
      line = line.slice(end + 3);
      commented = false;
    }
    for (let from = line.indexOf('<!--'); from !== -1; from = line.indexOf('<!--', from)) {
      if (insideCode(line, from)) {
        from += 4;
        continue;
      }
      const end = line.indexOf('-->', from);
      commented = end === -1;
      line = line.slice(0, from) + (commented ? '' : line.slice(end + 3));
    }
    fence = FENCE.exec(line)?.[1];
    return fence === undefined ? line : '';
  });
}

const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());

function named(header: string[], row: string): string {
  return cells(row)
    .map((cell, column) => (header[column] ? `${header[column]}: ${cell}` : cell))
    .join('; ');
}

/** The words of a Markdown text, without its links' targets and its emphasis. */
export function plain(markdown: string): string {
  return markdown
    .replace(/!?\[([^[\]]*)\]\([^()\s]*(?:\s+"[^"]*")?\)/g, '$1')
    .replace(/\*\*|__|~~|(?<![\w*])\*(?=\S)|(?<=\S)\*(?![\w*])/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isTable(line: string, next = ''): boolean {
  return line.includes('|') && next.includes('|') && next.includes('-') && TABLE_RULE.test(next);
}

export function readMarkdown(markdown: string): Markdown {
  const length = FRONTMATTER.exec(markdown)?.[0].length ?? 0;
  const fields = length === 0 ? {} : frontmatterOf(markdown);
  const skipped = markdown.slice(0, length).split('\n').length - 1;
  const lines = proseLines(markdown.slice(length));
  const sections: Section[] = [{ heading: '', level: 0, line: 1, around: [], blocks: [] }];
  const title = typeof fields?.title === 'string' ? fields.title : undefined;
  const found: Markdown = { frontmatter: fields, title, sections, lines: skipped + lines.length - (lines.at(-1) === '' ? 1 : 0) };
  let block: Block | undefined;
  let afterBlank = false;
  let header: string[] | undefined;
  let rule = 0;

  const open = (heading: string, level: number, line: number) => {
    if (level === 1) found.title ??= heading;
    const around: string[] = [];
    for (let above = sections.length - 1, limit = level; above >= 0 && limit > 2; above--) {
      const { heading: name, level: outer } = sections[above]!;
      if (outer === 0 || outer >= limit) continue;
      if (outer > 1) around.unshift(name);
      limit = outer;
    }
    sections.push({ heading, level, line, around, blocks: [] });
    block = undefined;
  };
  const start = (line: number, text: string, listItem: boolean) => {
    block = { line, text, listItem };
    sections.at(-1)!.blocks.push(block);
  };

  for (const [index, line] of lines.entries()) {
    const number = skipped + index + 1;
    if (line.trim() === '') {
      afterBlank = true;
      header = undefined;
      continue;
    }
    const heading = HEADING.exec(line);
    const underline = afterBlank || block?.listItem ? undefined : UNDERLINE.exec(line)?.[1];
    if (heading) {
      const words = line.slice(heading[0].length).trim();
      open(plain(words.replace(/(?<![^ \t])#+$/, '')), heading[1]!.length, number);
    } else if (underline !== undefined && block?.line === number - 1 && !block.text.includes('|')) {
      const { text } = sections.at(-1)!.blocks.pop()!;
      open(plain(text), underline.startsWith('=') ? 1 : 2, number - 1);
    } else if (header !== undefined && line.includes('|')) {
      if (number !== rule) start(number, named(header, line), false);
    } else if (isTable(line, lines[index + 1])) {
      header = cells(line);
      rule = number + 1;
      block = undefined;
    } else if (LIST_ITEM.test(line)) {
      start(number, line.trim(), true);
    } else if (block !== undefined && (!afterBlank || (block.listItem && INDENTED.test(line)))) {
      block.text += ` ${line.trim()}`;
    } else {
      start(number, line.trim(), false);
    }
    afterBlank = false;
  }
  return found;
}

/** The anchor GitHub gives a heading, as in a link to `#open-questions`. */
export function anchor(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replaceAll(' ', '-');
}
