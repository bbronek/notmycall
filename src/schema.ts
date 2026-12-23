import { parseDocument } from 'yaml';
import { z } from 'zod';
import { at, fileSchema } from './config.js';
import { FRONTMATTER } from './decisions.js';
import { askInput, checkInput, findInput, gapsInput, recordInput, whoInput } from './mcp.js';
import { CONFIG_FILE } from './names.js';
import { FOLLOW_UPS, ID_PATTERN, KIND_PATTERN, STATUSES, VIAS } from './record.js';
import { type TextKey, text } from './texts.js';
import { PRIORITIES } from './types.js';

type JsonSchema = z.core.JSONSchema.JSONSchema;

const DIALECT = 'https://json-schema.org/draft/2020-12/schema';
const BASE = 'https://raw.githubusercontent.com/bbronek/notmycall/main/schema/';
const TEAM_KEY = '^x-';

const id = z.string().regex(ID_PATTERN);
const moment = z.union([z.iso.datetime({ offset: true }), z.iso.date()]);
const option = z.number().int().min(1);
const strings = z.array(z.string());

const record = z.looseObject({
  id: id.optional(),
  status: z.enum(STATUSES).optional(),
  title: z.string().optional(),
  question: z.string(),
  decision: z.string(),
  note: z.string().optional(),
  decided_by: z.string().optional(),
  accountable: z.string().optional(),
  assumed_by: z.string().optional(),
  reason: z.string().optional(),
  confidence: z.number().min(0).max(1).optional(),
  model: z.string().optional(),
  decided_at: moment.optional(),
  via: z.enum(VIAS).optional(),
  awaiting: z.string().optional(),
  evidence: z.string().optional(),
  kind: z.string().regex(KIND_PATTERN).optional(),
  areas: strings.optional(),
  paths: strings.optional(),
  origin: z.string().optional(),
  documented: z.boolean().optional(),
  priority: z.enum(PRIORITIES).optional(),
  asked_by: z.string().optional(),
  asked_at: moment.optional(),
  options: strings.optional(),
  chosen_option: option.optional(),
  custom_answer: z.boolean().optional(),
  assumed_option: option.optional(),
  overturned: z.boolean().optional(),
  timed_out: z.boolean().optional(),
  follow_up: z.enum(FOLLOW_UPS).optional(),
  review_after: z.iso.date().optional(),
  supersedes: id.optional(),
  superseded_by: id.optional(),
  context: z.string().optional(),
});

const archive = z.looseObject({
  archive: z.int().min(1000).max(9999),
  decisions: z.array(z.intersection(record, z.looseObject({ id }))),
});

export const decisionSchema = z.union([record, archive]);

const definitions = z.registry<{ id: string }>().add(record, { id: 'decision' }).add(archive, { id: 'archive' });

const TOOLS = {
  find_decision: findInput,
  who_decides: whoInput,
  ask_decider: askInput,
  check_decision: checkInput,
  record_decision: recordInput,
  list_gaps: gapsInput,
};

function document(file: string, title: string, schema: JsonSchema): JsonSchema {
  return { $schema: DIALECT, $id: `${BASE}${file}`, title, ...schema };
}

function allowTeamKeys({ jsonSchema }: { jsonSchema: JsonSchema }): void {
  if (jsonSchema.type !== 'object' || jsonSchema.patternProperties !== undefined) return;
  jsonSchema.patternProperties = { [TEAM_KEY]: {} };
  const names = jsonSchema.propertyNames;
  if (typeof names === 'object' && names.pattern !== undefined) {
    jsonSchema.propertyNames = { anyOf: [names, { pattern: TEAM_KEY }] };
  }
}

export function buildSchemas(): Record<string, JsonSchema> {
  const target = 'draft-2020-12';
  const config = z.toJSONSchema(fileSchema, { target, override: allowTeamKeys });
  const decision = z.toJSONSchema(decisionSchema, { target, metadata: definitions });
  const inputs = Object.entries(TOOLS).map(([name, input]) => {
    const { $schema, ...schema } = z.toJSONSchema(input, { target, io: 'input' });
    return [name, schema];
  });
  return {
    'notmycall.v1.json': document('notmycall.v1.json', CONFIG_FILE, config),
    'decision.v1.json': document('decision.v1.json', 'Decision file', decision),
    'tools.v1.json': document('tools.v1.json', 'MCP tool inputs', { $defs: Object.fromEntries(inputs) }),
  };
}

const EXPECTED: Record<string, TextKey> = {
  array: 'config.expected_list',
  boolean: 'config.expected_boolean',
  object: 'config.expected_map',
  string: 'config.expected_text',
};

const FIELD_PROBLEMS: Record<string, TextKey> = {
  archive: 'validate.invalid_year',
  asked_at: 'validate.invalid_moment',
  assumed_option: 'validate.invalid_option',
  chosen_option: 'validate.invalid_option',
  decided_at: 'validate.invalid_moment',
  id: 'validate.invalid_id',
  kind: 'config.invalid_kind',
  review_after: 'config.invalid_date',
  superseded_by: 'validate.invalid_id',
  supersedes: 'validate.invalid_id',
};

function issueText(issue: z.core.$ZodIssue): string {
  const { path, input } = issue;
  if (input === undefined) return text('config.missing');
  if (issue.code === 'invalid_value') return text('config.expected_one_of', { values: issue.values.join(', ') });
  const field = path.at(-1);
  if (typeof field === 'string' && Object.hasOwn(FIELD_PROBLEMS, field)) {
    return text(FIELD_PROBLEMS[field]!, { value: JSON.stringify(input) });
  }
  return text((issue.code === 'invalid_type' && EXPECTED[issue.expected]) || 'config.expected_text');
}

/**
 * The problems of a decision file or a yearly archive, a YAML error with its line or a schema problem with its field,
 * and the ids an archive holds. Undefined for a markdown file without frontmatter, which is not a decision file.
 */
export function checkDecisionFile(markdown: string): { problems: string[]; archived?: string[] } | undefined {
  const match = FRONTMATTER.exec(markdown);
  if (!match) return undefined;
  const document = parseDocument(match[1]!);
  if (document.errors.length > 0) {
    const problems = document.errors.map(({ linePos, message, code }) =>
      text('config.yaml_syntax', {
        line: (linePos?.[0].line ?? 1) + 1,
        column: linePos?.[0].col ?? 1,
        reason: message.split(' at line ')[0] ?? code,
      }),
    );
    return { problems };
  }
  const fields: unknown = document.toJS();
  const [record, archive] = decisionSchema.options;
  const isArchive = typeof fields === 'object' && fields !== null && Object.hasOwn(fields, 'archive');
  const result = (isArchive ? archive : record).safeParse(fields, { reportInput: true });
  const problems = result.success ? [] : result.error.issues.map((issue) => at(issue.path, issueText(issue)));
  if (!isArchive) return { problems };
  const { decisions } = fields as { decisions?: unknown };
  const ids = Array.isArray(decisions) ? decisions.map((entry) => (entry as { id?: unknown } | null)?.id) : [];
  return { problems, archived: ids.filter((id) => typeof id === 'string') };
}
