import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { Document, isMap, isScalar } from 'yaml';
import { isFileInside, readSources } from './sources.js';
import { text } from './texts.js';
import type { SourceGlobs } from './types.js';
import { posixPath } from './values.js';

const ADR_FOLDERS = ['docs/adr', 'docs/adrs', 'doc/adr', 'docs/decisions', 'docs/architecture/decisions'];
/** Where adr-tools keeps the name of the folder it was told to use. */
const ADR_TOOLS_FILE = '.adr-dir';

const SPEC_KIT = ['.specify/memory/constitution.md', 'specs/*/{spec,plan,research,data-model}.md'];
const SPEC_KIT_SHAPE = 'specs/*/spec.md';
const SPEC_GLOBS = [
  'docs/specs/**/*.md',
  'openspec/specs/**/*.md',
  'openspec/changes/*/{proposal,design}.md',
  'openspec/changes/*/specs/**/*.md',
  '.kiro/specs/*/{requirements,design,bugfix}.md',
];

function adrToolsFolder(root: string): string[] {
  if (!existsSync(join(root, ADR_TOOLS_FILE)) || !isFileInside(root, ADR_TOOLS_FILE)) return [];
  const folder = posix.normalize(posixPath(readFileSync(join(root, ADR_TOOLS_FILE), 'utf8').trim())).replace(/\/$/, '');
  return /^[\w-][\w./-]*$/.test(folder) ? [folder] : [];
}

const holds = (root: string, kind: keyof SourceGlobs, glob: string) =>
  readSources(root, { adrs: [], specs: [], [kind]: [glob] }).documents.length > 0;

/** The globs of the usual folders of ADRs and specs that hold some, or undefined when the repo has neither. */
export function findSourceFolders(root: string): SourceGlobs | undefined {
  const folders = [...new Set([...adrToolsFolder(root), ...ADR_FOLDERS])];
  const adrs = folders.map((folder) => `${folder}/**/*.md`).filter((glob) => holds(root, 'adrs', glob));
  const specKit = existsSync(join(root, '.specify')) || holds(root, 'specs', SPEC_KIT_SHAPE);
  const candidates = [...(specKit ? SPEC_KIT : ['specs/**/*.md']), ...SPEC_GLOBS];
  const specs = candidates.filter((glob) => holds(root, 'specs', glob));
  return adrs.length + specs.length === 0 ? undefined : { adrs, specs };
}

/** The `sources` section of a config, as init writes it and doctor suggests it. */
export function sourcesSection({ adrs, specs }: SourceGlobs): string {
  const document = new Document({
    sources: { ...(adrs.length === 0 ? {} : { adrs }), ...(specs.length === 0 ? {} : { specs }) },
  });
  const [pair] = isMap(document.contents) ? document.contents.items : [];
  if (isScalar(pair?.key)) pair.key.commentBefore = ` ${text('init.config_sources')}`;
  return document.toString({ lineWidth: 0 });
}
