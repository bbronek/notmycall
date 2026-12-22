import { cpSync, mkdtempSync, readdirSync, readFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { parseConfig } from '../src/config.js';
import { DecisionLog, renderDecision } from '../src/decisions.js';
import { resolveRoute } from '../src/routing.js';
import { VIAS } from '../src/record.js';
import { buildSchemas } from '../src/schema.js';
import { NotMyCallError, type Decision, type Route } from '../src/types.js';
import { removeFolder } from './remove-folder.js';

const CONFORMANCE = join(import.meta.dirname, '..', 'conformance');
const MODIFIED = new Date('2026-02-01T09:00:00Z');

interface RouteCase {
  name: string;
  kind?: string;
  paths?: string[];
  route: unknown;
}

interface IdCase {
  name: string;
  question: string;
  title?: string;
  at: string;
  taken?: string[];
  id: string;
}

type Fields = Record<string, unknown>;

const read = (...path: string[]) => readFileSync(join(CONFORMANCE, ...path), 'utf8');
const json = <T>(...path: string[]): T => JSON.parse(read(...path)) as T;
const fixtures = (dir: string, extension: string) =>
  readdirSync(join(CONFORMANCE, dir))
    .filter((file) => file.endsWith(extension))
    .map((file) => file.slice(0, -extension.length))
    .sort();
const decisionFiles = readdirSync(join(CONFORMANCE, 'decisions'), { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.md'))
  .map((file) => file.split(sep).join('/'))
  .sort();

function location(pointer: string): string {
  const segments = pointer.split('/').slice(1);
  return segments.map((key, index) => (/^\d+$/.test(key) ? `[${key}]` : `${index === 0 ? '' : '.'}${key}`)).join('');
}

function problemsIn(content: string): string[] {
  try {
    parseConfig(content);
    return [];
  } catch (error) {
    if (!(error instanceof NotMyCallError)) throw error;
    return error.message.split('\n').map((problem) => problem.slice(0, problem.indexOf(': ')));
  }
}

function record(decision: Decision) {
  const fields: unknown = parse(renderDecision(decision).split('---\n')[1] ?? '');
  return { ...(fields as object), file: decision.file };
}

function answer(route: Route) {
  return {
    decider: route.decider.key,
    area: route.area?.name ?? null,
    role: route.role ?? null,
    matched_by: route.matchedBy,
    because: route.because,
  };
}

describe.each(fixtures('routing', '.yml'))('conformance/routing/%s.yml', (name) => {
  const config = parseConfig(read('routing', `${name}.yml`));

  it.each(json<RouteCase[]>('routing', `${name}.routes.json`))('$name', ({ kind, paths, route }) => {
    expect(answer(resolveRoute(config, { kind, paths }))).toEqual(route);
  });
});

describe.each(fixtures('config', '.yml'))('conformance/config/%s.yml', (name) => {
  it('reports a problem at each expected location and nowhere else', () => {
    const expected = json<string[]>('config', `${name}.problems.json`).map(location);

    expect(problemsIn(read('config', `${name}.yml`)).sort()).toEqual(expected.sort());
  });
});

describe('conformance/decisions', () => {
  const dir = join(CONFORMANCE, 'decisions');
  let root = '';
  let decisions: Decision[] = [];

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'notmycall-conformance-'));
    cpSync(dir, join(root, 'decisions'), { recursive: true, filter: (path) => !path.endsWith('.json') });
    for (const file of decisionFiles) utimesSync(join(root, 'decisions', file), MODIFIED, MODIFIED);
    decisions = new DecisionLog(root, join(root, 'state')).list();
  });

  afterAll(() => {
    removeFolder(root);
  });

  it.each(decisionFiles)('reads %s to its expected records', (file) => {
    const records = decisions.filter((decision) => decision.file === `decisions/${file}`).map(record);

    expect(records).toEqual(json('decisions', file.replace(/\.md$/, '.json')));
  });
});

describe('conformance/ids.json', () => {
  let root = '';

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'notmycall-conformance-'));
  });

  afterAll(() => {
    removeFolder(root);
  });

  it.each(json<IdCase[]>('ids.json'))('$name', ({ question, title, at, taken = [], id }) => {
    const log = new DecisionLog(root, join(root, 'state'));

    expect(log.makeId({ question, title }, new Date(at), (candidate) => !taken.includes(candidate))).toBe(id);
  });
});

describe('conformance fixtures against the JSON Schemas', () => {
  const ajv = new Ajv2020({ allErrors: true, formats: { date: true, 'date-time': true } });
  const schemas = buildSchemas();
  for (const schema of Object.values(schemas)) ajv.addSchema(schema);
  const validator = (file: string) => ajv.getSchema(schemas[file]!.$id!)!;
  const configs = [
    ...fixtures('routing', '.yml').map((name) => ({ file: `routing/${name}.yml`, problems: [] })),
    ...fixtures('config', '.yml').map((name) => ({
      file: `config/${name}.yml`,
      problems: json<string[]>('config', `${name}.problems.json`),
    })),
  ];

  function pointer(error: ErrorObject): string {
    const { instancePath, params, propertyName } = error;
    const key: unknown = propertyName ?? params.propertyName ?? params.additionalProperty ?? params.missingProperty;
    return typeof key === 'string' ? `${instancePath}/${key}` : instancePath;
  }

  function schemaProblems(yaml: string): string[] {
    const validate = validator('notmycall.v1.json');
    return validate(parse(yaml)) ? [] : [...new Set(validate.errors?.map(pointer))];
  }

  it('compiles the three schemas', () => {
    for (const file of Object.keys(schemas)) expect(validator(file)).toBeTypeOf('function');
  });

  it.each(configs)('finds problems in $file only where the tool finds them', ({ file, problems }) => {
    for (const problem of schemaProblems(read(file))) expect(problems).toContain(problem);
  });

  it('fails a misspelled key with the path of that key', () => {
    expect(schemaProblems(read('config', 'unknown-keys.yml'))).toEqual(json('config', 'unknown-keys.problems.json'));
  });

  const withFrontmatter = decisionFiles.filter((file) => read('decisions', file).startsWith('---\n'));

  const knownVia = ({ via }: Fields) => via === undefined || VIAS.some((known) => known === via);

  function readAsWritten(fields: Fields, records: Fields[]): boolean {
    const written = (Array.isArray(fields.decisions) ? fields.decisions : [fields]) as Fields[];
    return (
      written.length === records.length &&
      written.every(
        (entry, index) =>
          knownVia(entry) &&
          Object.entries(entry).every(([key, value]) => isDeepStrictEqual(records[index]?.[key], value)),
      )
    );
  }

  it.each(withFrontmatter)('accepts decisions/%s exactly when the tool reads every field as written', (file) => {
    const fields = parse(read('decisions', file).split('---\n')[1] ?? '') as Fields;
    const records = json<Fields[]>('decisions', file.replace(/\.md$/, '.json'));

    expect(validator('decision.v1.json')(fields)).toBe(readAsWritten(fields, records));
  });

  it('accepts every record the tool reads, unless its via comes from a later release', () => {
    const records = withFrontmatter.flatMap((file) => json<Fields[]>('decisions', file.replace(/\.md$/, '.json')));

    for (const { file, ...record } of records) expect(validator('decision.v1.json')(record)).toBe(knownVia(record));
  });
});
