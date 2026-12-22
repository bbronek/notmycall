import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isNode } from 'yaml';
import { soloConfig, startingDocument } from './config.js';
import { text } from './texts.js';

export interface CodeownersRule {
  line: number;
  pattern: string;
  owners: string[];
  globs: string[];
}

export interface CodeownersFile {
  file: string;
  rules: CodeownersRule[];
}

const PLACES = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];
const LITERAL_IN_CODEOWNERS = '[]{}()!+@';
const WILDCARD = /(^|[^\\])[*?]/;

function tokens(line: string): string[] {
  const found: string[] = [];
  let token = '';
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (char === '\\' && index + 1 < line.length) {
      token += char + line[++index];
    } else if (char === ' ' || char === '\t') {
      if (token !== '') found.push(token);
      token = '';
    } else if (char === '#' && token === '') {
      return found;
    } else {
      token += char;
    }
  }
  return token === '' ? found : [...found, token];
}

function glob(segment: string): string {
  return segment.replace(/\\(.)|(.)/g, (_, escaped: string | undefined, char: string) => {
    if (escaped === undefined) return LITERAL_IN_CODEOWNERS.includes(char) ? `\\${char}` : char;
    return LITERAL_IN_CODEOWNERS.includes(escaped) || escaped === '*' || escaped === '?' ? `\\${escaped}` : escaped;
  });
}

function globsOf(pattern: string): string[] {
  const directory = pattern.endsWith('/');
  const segments = pattern.split('/').filter((segment) => segment !== '');
  const last = segments.at(-1);
  if (last === undefined) return [];
  const anchored = pattern.slice(0, directory ? -1 : undefined).includes('/') || segments[0] === '**';
  const body = segments.map(glob).join('/');
  const base = anchored ? body : `**/${body}`;
  if (directory) return [`${base}/**`];
  return WILDCARD.test(last) ? [base] : [base, `${base}/**`];
}

export function parseCodeowners(text: string): CodeownersRule[] {
  return text.split(/\r?\n/).flatMap((line, index) => {
    const [pattern, ...owners] = tokens(line);
    if (pattern === undefined || pattern.startsWith('!')) return [];
    const globs = globsOf(pattern);
    return globs.length === 0 ? [] : [{ line: index + 1, pattern, owners, globs }];
  });
}

export async function readCodeowners(root: string): Promise<CodeownersFile | undefined> {
  for (const file of PLACES) {
    const content = await readFile(join(root, ...file.split('/')), 'utf8').catch(() => undefined);
    if (content !== undefined) return { file, rules: parseCodeowners(content) };
  }
  return undefined;
}

function contact(owner: string): Record<string, string> {
  if (owner.startsWith('@')) return { github: owner.slice(1) };
  return owner.includes('@') ? { email: owner } : {};
}

function unique(name: string, taken: Set<string>): string {
  let candidate = name;
  for (let count = 2; taken.has(candidate); count++) candidate = `${name}-${count}`;
  taken.add(candidate);
  return candidate;
}

export function toConfig(rules: CodeownersRule[], fallback: string | undefined): string {
  const people: Record<string, Record<string, string>> = {};
  const keys = new Map<string, string>();
  const taken = new Set<string>();
  for (const owner of rules.flatMap(({ owners }) => owners)) {
    if (keys.has(owner)) continue;
    const handle = owner.startsWith('@') ? owner.slice(1) : owner.split('@')[0]!;
    const key = unique(handle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), taken);
    keys.set(owner, key);
    people[key] = contact(owner);
  }

  const everything = rules.findLast(({ pattern }) => pattern === '*')?.owners ?? [];
  let decider = everything[0] === undefined ? undefined : keys.get(everything[0]);
  if (decider === undefined) {
    const solo = soloConfig(fallback);
    decider = solo.default;
    const name = solo.people[decider]?.name;
    people[decider] ??= name === undefined ? {} : { name };
  }

  const names = new Set<string>();
  const areas = rules.map(({ pattern, owners, globs }) => {
    const [first] = owners;
    const owner = first === undefined ? decider : keys.get(first)!;
    return { name: unique(pattern, names), owner, paths: globs };
  });

  const document = startingDocument({ people, areas, default: decider });
  const comment = (path: Array<string | number>, line: string) => {
    const node = document.getIn(path, true);
    if (isNode(node)) node.comment = ` ${line}`;
  };
  for (const [owner, key] of keys) {
    if (owner.startsWith('@') && owner.includes('/')) comment(['people', key], text('codeowners.team'));
  }
  rules.forEach(({ owners }, index) => {
    if (owners.length === 0) comment(['areas', index], text('codeowners.no_owner'));
    if (owners.length > 1) {
      comment(['areas', index], text('codeowners.more_owners', { owners: owners.slice(1).join(', ') }));
    }
  });
  return document.toString({ lineWidth: 0 });
}
