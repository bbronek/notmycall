import { randomUUID } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, posix, relative, sep } from 'node:path';
import { Document, isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { DEFAULTS } from './defaults.js';
import {
  archivedRecords,
  candidateId,
  ID_PATTERN,
  keepingUnknown,
  STATUSES,
  toArchiveFields,
  toDecision,
  toFields,
  VIAS,
  writtenVia,
} from './record.js';
import type { ParsedDecision } from './record.js';
import { PRIVATE_DIR, REMOVE, refuseLinkOut, renameOver } from './state.js';
import { text } from './texts.js';
import { NotMyCallError } from './types.js';
import type { Decision } from './types.js';
import { isObject } from './values.js';

const DATED = /^(\d{4})-(\d{2})-/;
const YEAR = /^\d{4}/;
const ARCHIVE_FILE = /^\d{4}\.md$/;
const COMPACT_CLAIM = 'compact.claim';

export const FRONTMATTER = /^\uFEFF?---\r?\n((?:[\s\S]*?\r?\n)?)---[ \t]*(?:\r?\n|$)/;
const YAML_OPTIONS = { flowCollectionPadding: false, lineWidth: 0 };

function answeredBy({ assumedBy: agent, accountable: person, confidence }: Decision): string | undefined {
  if (agent === undefined) return undefined;
  if (person === undefined || confidence === undefined) return text('decision.answered_by_agent', { agent });
  return text('decision.answered_by', { agent, person, confidence });
}

function facts(decision: ParsedDecision): string[] {
  const date = decision.decidedAt.slice(0, 10);
  const by = decision.decidedBy;
  const via = writtenVia(decision);
  const known = VIAS.find((candidate) => candidate === via);
  const provenance =
    decision.status === 'assumed'
      ? [
          answeredBy(decision) ?? text('decision.assumed', { date }),
          decision.awaiting && text('decision.awaiting', { person: decision.awaiting }),
        ]
      : [text('decision.decided', { by, date, via: known ? text(`via.${known}`) : via }), answeredBy(decision)];
  return [
    ...provenance,
    decision.kind && text('decision.kind', { kind: decision.kind }),
    decision.areas?.length && text('decision.area', { areas: decision.areas.join(', ') }),
    decision.origin && text('decision.origin', { origin: decision.origin }),
  ].filter((fact): fact is string => Boolean(fact));
}

function answer(decision: ParsedDecision, more: string[] = []): string {
  return `${text('decision.answer', { decision: decision.decision })}\n${[...facts(decision), ...more].join(' ')}`;
}

function body(decision: ParsedDecision): string {
  const by = decision.decidedBy;
  const sections = [`# ${decision.title ?? decision.question}`, decision.title && decision.question, answer(decision)];
  const agent = decision.assumedBy;
  if (decision.options?.length) {
    const items = decision.options.map((option, index) => {
      const assumed = agent ? text('decision.answered_option', { agent }) : text('decision.assumed_option');
      const marks = [
        index === decision.assumed && assumed,
        index === decision.chosen && text('decision.chosen'),
      ];
      return [`${index + 1}. ${option}`, ...marks].filter(Boolean).join(' ');
    });
    sections.push(`## ${text('decision.options')}`, items.join('\n'));
  }
  if (agent && decision.reason) sections.push(`## ${text('decision.reason', { agent })}`, decision.reason);
  if (decision.note) sections.push(`## ${text('decision.note', { by })}`, decision.note);
  if (decision.context) sections.push(`## ${text('decision.context')}`, decision.context);
  return sections.filter(Boolean).join('\n\n');
}

function supersededFile(markdown: string, by: string): string {
  const [whole = '', fields = ''] = FRONTMATTER.exec(markdown) ?? [];
  const eol = whole.includes('\r\n') ? '\r\n' : '\n';
  const yaml = parseDocument(fields);
  yaml.set('status', 'superseded');
  yaml.set('superseded_by', by);
  return `---\n${yaml.toString(YAML_OPTIONS)}---\n`.replaceAll('\n', eol) + markdown.slice(whole.length);
}

function flowLists(record: unknown): void {
  for (const key of ['areas', 'paths']) {
    const list = isMap(record) && record.get(key, true);
    if (isSeq(list)) list.flow = true;
  }
}

export function renderDecision(decision: Decision): string {
  const yaml = new Document(toFields(decision));
  flowLists(yaml.contents);
  return `---\n${yaml.toString(YAML_OPTIONS)}---\n\n${body(decision)}\n`;
}

interface ArchiveEntry {
  record: Record<string, unknown>;
  decision?: ParsedDecision;
}

function renderArchive(year: string, archived: ArchiveEntry[]): string {
  const yaml = new Document(toArchiveFields(year, archived.map(({ record }) => record)));
  const records = yaml.get('decisions', true);
  if (isSeq(records)) records.items.forEach(flowLists);
  const decisions = archived.flatMap(({ decision }) => decision ?? []);
  const sections = decisions.map((decision) => {
    const superseded = decision.supersededBy && text('decision.superseded', { id: decision.supersededBy });
    return [
      `## ${decision.title ?? decision.question}`,
      `\`${decision.id}\``,
      decision.title && decision.question,
      answer(decision, superseded ? [superseded] : []),
    ];
  });
  const head = [`# ${text('archive.heading', { year })}`, text('archive.intro')];
  return `---\n${yaml.toString(YAML_OPTIONS)}---\n\n${[...head, ...sections.flat()].filter(Boolean).join('\n\n')}\n`;
}

/**
 * Reads a decision file. Returns undefined when the file is not a decision: no frontmatter, invalid YAML, or no
 * question and decision. Fields of the wrong type are ignored, so a slip in a hand-written file costs that field only.
 * Keys this version does not know are kept, and renderDecision writes them back.
 */
export function parseDecision(markdown: string, file: string, modified: Date): Decision | undefined {
  const fields = frontmatterOf(markdown);
  return fields && toDecision(fields, basename(file, '.md'), file, modified);
}

export interface DecisionRecord {
  frontmatter: Record<string, unknown>;
  decision: Decision;
}

function keepDigits(record: unknown): void {
  for (const key of ['question', 'decision']) {
    const value = isMap(record) && record.get(key, true);
    if (isScalar(value) && typeof value.value === 'number') value.value = value.source;
  }
}

export function frontmatterOf(markdown: string): Record<string, unknown> | undefined {
  const [, yaml] = FRONTMATTER.exec(markdown) ?? [];
  if (yaml === undefined) return undefined;
  const document = parseDocument(yaml);
  if (document.errors.length > 0) return undefined;
  keepDigits(document.contents);
  const archived = isMap(document.contents) && document.contents.get('decisions', true);
  if (isSeq(archived)) archived.items.forEach(keepDigits);
  try {
    const data: unknown = document.toJS();
    return isObject(data) ? data : undefined;
  } catch {
    return undefined;
  }
}

function records(entries: [string, Record<string, unknown>][], file: string, modified: Date): DecisionRecord[] {
  return entries.flatMap(([name, frontmatter]) => {
    const decision = toDecision(frontmatter, basename(name, '.md'), file, modified);
    return decision ? [{ frontmatter, decision }] : [];
  });
}

export function recordsOfFile(markdown: string, file: string, modified: Date): DecisionRecord[] {
  const frontmatter = frontmatterOf(markdown);
  return frontmatter ? records([[basename(file), frontmatter]], file, modified) : [];
}

export function recordsOfArchive(markdown: string, file: string, modified: Date): DecisionRecord[] {
  return records([...archivedRecords(frontmatterOf(markdown))], file, modified);
}

function compactable(decision: Decision, now: Date): boolean {
  if (decision.status === 'superseded') return true;
  const old = now.getTime() - Date.parse(decision.decidedAt) >= DEFAULTS.compact.fyiAgeMs;
  const linked = decision.origin !== undefined;
  return decision.priority === 'fyi' && old && !linked && decision.awaiting === undefined && decision.followUp !== 'open';
}

function holdsOwnText(markdown: string, decision: ParsedDecision): boolean {
  const plain = (text: string) => text.replaceAll('\r\n', '\n').trim();
  const [frontmatter = ''] = FRONTMATTER.exec(markdown) ?? [];
  const written = plain(markdown.slice(frontmatter.length));
  const beforeSuperseded: ParsedDecision[] = [decision, { ...decision, status: 'assumed' }];
  return written !== '' && !beforeSuperseded.some((version) => plain(body(version)) === written);
}

function ahead(copy: Decision, own: Decision | undefined): boolean {
  if (own === undefined) return true;
  const status = STATUSES.indexOf(copy.status) - STATUSES.indexOf(own.status);
  if (status !== 0) return status > 0;
  const answered = Date.parse(copy.decidedAt) - Date.parse(own.decidedAt);
  if (answered !== 0) return answered > 0;
  return (copy.followUp === 'done' && own.followUp === 'open') || (copy.documented === true && !own.documented);
}

function archiveRecords(path: string): Map<string, Record<string, unknown>> {
  return archivedRecords(frontmatterOf(readFileSync(path, 'utf8')));
}

interface Archive {
  records: Map<string, Record<string, unknown>>;
  unread: Record<string, unknown>[];
}

function archiveToRewrite(path: string, file: string): Archive {
  if (!existsSync(path)) return { records: new Map(), unread: [] };
  const fields = frontmatterOf(readFileSync(path, 'utf8'));
  if (!Array.isArray(fields?.decisions)) throw new NotMyCallError(text('error.archive_unreadable', { file }));
  const records = archivedRecords(fields);
  const read = new Set(records.values());
  return { records, unread: fields.decisions.filter((record) => !read.has(record)) };
}

function markdownFiles(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.md') && !name.startsWith('.')) : [];
}

function firstMarkdownByName(
  root: string,
  dir: string,
  skip: ReadonlySet<string>,
  found = new Map<string, string>(),
): Map<string, string> {
  if (!existsSync(dir)) return found;
  const entries = readdirSync(dir, { withFileTypes: true }).filter((entry) => !entry.name.startsWith('.'));
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) refuseLinkOut(root, path);
    if (entry.isDirectory()) firstMarkdownByName(root, path, skip, found);
    else if (entry.name.endsWith('.md') && !skip.has(path) && !found.has(entry.name)) found.set(entry.name, path);
  }
  return found;
}

interface Moving {
  name: string;
  path: string;
  snapshot: string;
  decision: ParsedDecision;
}

interface Archived {
  archive: string;
  record: Record<string, unknown>;
}

type Own = { file: string } | Archived;

const located = (own: Own) => ('file' in own ? own.file : own.archive);

function save(path: string, content: string, exclusive = false): boolean {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const temporary = join(dir, `.${randomUUID()}.tmp`);
  writeFileSync(temporary, content);
  try {
    // Unlike a rename, a hard link fails when the name is taken, and it shows the whole file at once.
    if (exclusive) linkSync(temporary, path);
    else renameOver(temporary, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  } finally {
    rmSync(temporary, REMOVE);
  }
}

/**
 * The decision files of one repo, and their copies in the state directory that every worktree of the clone shares,
 * so a decision recorded on one branch is found at once from the others. A new file goes into the folders of the
 * year and month its id starts with; a file anywhere under the decisions directory counts and is rewritten where it
 * is. While the clone has other worktrees, a worktree gets the file of a new decision only by adopting it, as the
 * worktree whose agent asked, so the file is committed with the work it belongs to. The repo's own file wins over the
 * copy unless the copy has moved further along, as when another worktree recorded an answer: to a later status, from
 * assumed to decided to superseded, to a later answer, or to the same answer with its follow-up or its document closed.
 * Reading then brings the own file up to date. No reader ever sees half a file.
 */
export class DecisionLog {
  readonly dir: string;
  private readonly shared: string;
  private readonly root: string;
  private readonly stateDir: string;
  private readonly decisionsDir: string;

  constructor(root: string, stateDir: string, decisionsDir: string = DEFAULTS.config.decisionsDir) {
    this.root = root;
    this.stateDir = stateDir;
    this.decisionsDir = decisionsDir;
    this.dir = join(root, decisionsDir);
    this.shared = join(stateDir, 'decisions');
  }

  list(): Decision[] {
    const owned = this.owned();
    const names = new Set([...owned.keys(), ...markdownFiles(this.shared)]);
    return [...names].sort().flatMap((name) => this.read(name, owned.get(name)) ?? []);
  }

  get(id: string): Decision | undefined {
    const name = this.name(id);
    return this.read(name, this.own(name));
  }

  /**
   * Writes the shared copy, and this worktree's file when it is here already or the clone has no other worktree. With
   * exclusive, the decision is created only if no file has its id yet; otherwise nothing is written. Frontmatter keys
   * this version does not know stay as the file had them.
   */
  write(decision: Decision): Decision;
  write(decision: Decision, options: { exclusive: true }): Decision | undefined;
  write(decision: Decision, options: { exclusive?: boolean } = {}): Decision | undefined {
    const name = this.name(decision.id);
    const own = this.own(name);
    const previous = options.exclusive ? undefined : this.read(name, own);
    const content = renderDecision(keepingUnknown(decision, previous));
    if (options.exclusive) {
      if (own || !this.saveCopy(name, content, true)) return undefined;
    } else {
      this.saveCopy(name, content);
    }
    const path = own && 'file' in own ? own.file : this.newFile(name);
    if (own && 'archive' in own) this.restore(name, own.archive, content);
    else if (own || this.onlyWorktree()) save(path, content);
    return { ...decision, file: this.file(path) };
  }

  /** Puts the latest version of a decision into this worktree, whose agent asked the question, unless it is here. */
  adopt(id: string): void {
    const name = this.name(id);
    const copy = join(this.shared, name);
    if (!this.own(name) && existsSync(copy)) save(this.newFile(name), readFileSync(copy, 'utf8'));
  }

  /**
   * Marks a decision as replaced by a newer one. Only the frontmatter of its own file changes, so a hand-written body
   * survives. An archived decision gets a file of its own again.
   */
  supersede(id: string, by: string): Decision {
    this.name(by);
    const name = this.name(id);
    const own = this.own(name);
    const { markdown, decision } = this.load(name, own) ?? {};
    if (!decision) {
      const file = this.file(own ? located(own) : this.newFile(name));
      throw new NotMyCallError(text('error.decision_missing', { id, file }));
    }
    const superseded: ParsedDecision = { ...decision, status: 'superseded', supersededBy: by };
    const content = markdown ? supersededFile(markdown, by) : renderDecision(superseded);
    this.saveCopy(name, content);
    if (own && 'archive' in own) {
      this.restore(name, own.archive, content);
      return { ...superseded, file: this.file(this.newFile(name)) };
    }
    if (own) save(own.file, content);
    return superseded;
  }

  /**
   * Moves into the archive file of its year every superseded decision of this worktree, and every fyi decision
   * older than DEFAULTS.compact.fyiAgeMs that awaits nobody, has no open follow-up and completes no document, which may
   * link to its file. Returns what it archived.
   * A decision that no archive can hold stays: its name is not an id, or neither its name nor its date gives a year.
   * So does a file whose text a person wrote or added to, since an archive keeps only the fields.
   * Each archive is written whole before the files it replaces are deleted. A file that changed meanwhile stays, and
   * so does a copy in the state directory that has moved further along, so the answer it holds wins over the record.
   */
  compact(now: Date): Decision[] {
    this.claim(now.toISOString(), (claimedAt) => now.getTime() - claimedAt >= DEFAULTS.files.claimStaleMs);
    try {
      const years = new Map<string, Moving[]>();
      for (const [name, own] of this.owned()) {
        if ('archive' in own) continue;
        const { markdown, decision } = this.load(name, own) ?? {};
        if (markdown === undefined || decision === undefined || !compactable(decision, now)) continue;
        if (holdsOwnText(markdown, decision)) continue;
        const year = DATED.exec(name)?.[1] ?? YEAR.exec(decision.decidedAt)?.[0];
        if (year === undefined || !ID_PATTERN.test(decision.id)) continue;
        years.set(year, [...(years.get(year) ?? []), { name, path: own.file, snapshot: markdown, decision }]);
      }
      return [...years].sort().flatMap(([year, moving]) => this.archive(year, moving));
    } finally {
      rmSync(join(this.stateDir, COMPACT_CLAIM), REMOVE);
    }
  }

  /**
   * Returns the first free id for a new decision: the UTC date and a slug, then the same with -2, -3 appended.
   * Each candidate that has no decision file is offered to claim, which should take it atomically and return false
   * when the id is already used, by a ticket or by another process that got there first.
   */
  makeId(source: Pick<Decision, 'title' | 'question'>, now: Date, claim: (id: string) => boolean): string {
    const owned = this.owned();
    for (let n = 1; ; n++) {
      const id = candidateId(source, now, n);
      const name = this.name(id);
      if (!owned.has(name) && !existsSync(join(this.shared, name)) && claim(id)) return id;
    }
  }

  // Git keeps a record of each linked worktree under worktrees/ in its common directory, which holds the state
  // directory, and removes the folder with the last one.
  private onlyWorktree(): boolean {
    return !existsSync(join(this.root, '.git')) || !existsSync(join(dirname(this.stateDir), 'worktrees'));
  }

  private name(id: string): string {
    if (!ID_PATTERN.test(id)) throw new NotMyCallError(text('error.decision_id', { id }));
    return `${id}.md`;
  }

  private archive(year: string, moving: Moving[]): Decision[] {
    const path = join(this.dir, DEFAULTS.compact.archiveDir, `${year}.md`);
    const file = this.file(path);
    const archive = archiveToRewrite(path, file);
    for (const { name, decision } of moving) archive.records.set(name, toFields(decision));
    this.saveArchive(path, archive);
    return moving.map(({ name, path: own, snapshot, decision }) => {
      if (existsSync(own) && readFileSync(own, 'utf8') === snapshot) {
        rmSync(own, REMOVE);
        for (let dir = dirname(own); dir !== this.dir && readdirSync(dir).length === 0; dir = dirname(dir)) {
          rmdirSync(dir);
        }
      }
      const copy = this.version(join(this.shared, name), file)?.decision;
      if (copy && !ahead(copy, decision)) rmSync(join(this.shared, name), REMOVE);
      return { ...decision, file };
    });
  }

  private saveArchive(path: string, { records, unread }: Archive): void {
    if (records.size + unread.length === 0) {
      rmSync(path, REMOVE);
      return;
    }
    const file = this.file(path);
    const modified = existsSync(path) ? statSync(path).mtime : new Date(0);
    const archived = [...records]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, record]) => ({ record, decision: toDecision(record, basename(name, '.md'), file, modified) }));
    save(path, renderArchive(basename(path, '.md'), [...archived, ...unread.map((record) => ({ record }))]));
  }

  private saveCopy(name: string, content: string, exclusive = false): boolean {
    mkdirSync(this.shared, PRIVATE_DIR);
    return save(join(this.shared, name), content, exclusive);
  }

  private restore(name: string, archive: string, content: string): void {
    this.claim('', () => false);
    try {
      save(this.newFile(name), content);
      const rest = archiveToRewrite(archive, this.file(archive));
      rest.records.delete(name);
      this.saveArchive(archive, rest);
    } finally {
      rmSync(join(this.stateDir, COMPACT_CLAIM), REMOVE);
    }
  }

  private claim(stamp: string, takesOver: (claimedAt: number) => boolean): void {
    const file = join(this.stateDir, COMPACT_CLAIM);
    mkdirSync(this.stateDir, PRIVATE_DIR);
    for (let attempt = 1; ; attempt++) {
      try {
        writeFileSync(file, stamp, { flag: 'wx' });
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      const claimedAt = existsSync(file) ? Date.parse(readFileSync(file, 'utf8')) || statSync(file).mtimeMs : NaN;
      if (takesOver(claimedAt)) {
        rmSync(file, REMOVE);
      } else if (attempt < DEFAULTS.files.renameAttempts) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, DEFAULTS.files.renameRetryMs);
      } else {
        throw new NotMyCallError(text('error.compact_claimed', { file }));
      }
    }
  }

  private archives(): string[] {
    const dir = join(this.dir, DEFAULTS.compact.archiveDir);
    return markdownFiles(dir)
      .filter((name) => ARCHIVE_FILE.test(name))
      .sort()
      .map((name) => join(dir, name));
  }

  private archived(archives: string[]): Map<string, Own> {
    const found = new Map<string, Own>();
    for (const path of archives) {
      for (const [name, record] of archiveRecords(path)) {
        if (!found.has(name)) found.set(name, { archive: path, record });
      }
    }
    return found;
  }

  private owned(): Map<string, Own> {
    const archives = this.archives();
    const owned = this.archived(archives);
    for (const [name, file] of this.markdown(archives)) owned.set(name, { file });
    return owned;
  }

  private markdown(archives: string[]): Map<string, string> {
    refuseLinkOut(this.root, this.dir);
    return firstMarkdownByName(this.root, this.dir, new Set(archives));
  }

  private own(name: string): Own | undefined {
    const archives = this.archives();
    const file = this.markdown(archives).get(name);
    return file === undefined ? this.archived(archives).get(name) : { file };
  }

  private newFile(name: string): string {
    const [, year, month] = DATED.exec(name) ?? [];
    return year && month ? join(this.dir, year, month, name) : join(this.dir, name);
  }

  private file(path: string): string {
    return posix.join(this.decisionsDir, ...relative(this.dir, path).split(sep));
  }

  private load(name: string, own: Own | undefined) {
    const file = this.file(own ? located(own) : this.newFile(name));
    const mine = own && ('archive' in own ? this.record(name, own, file) : this.version(own.file, file));
    const copy = this.version(join(this.shared, name), file);
    if (!copy?.decision || !ahead(copy.decision, mine?.decision)) return mine ?? copy;
    if (own && 'file' in own && mine?.decision) save(own.file, copy.markdown);
    return copy;
  }

  private record(name: string, { archive, record }: Archived, file: string) {
    const decision = toDecision(record, basename(name, '.md'), file, statSync(archive).mtime);
    return { markdown: undefined, decision };
  }

  private version(path: string, file: string) {
    if (!existsSync(path)) return undefined;
    const markdown = readFileSync(path, 'utf8');
    return { markdown, decision: parseDecision(markdown, file, statSync(path).mtime) };
  }

  private read(name: string, own: Own | undefined): ParsedDecision | undefined {
    return this.load(name, own)?.decision;
  }
}
