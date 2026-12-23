import { execFile } from 'node:child_process';
import type { Stats } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { dirname, join, posix, relative, resolve, sep, win32 } from 'node:path';
import { promisify } from 'node:util';
import { Document, isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { z } from 'zod';
import { DEFAULTS } from './defaults.js';
import { CONFIG_FILE, ENV_PREFIX } from './names.js';
import { KIND_PATTERN } from './record.js';
import { text, type TextKey } from './texts.js';
import { NotMyCallError, PRIORITIES, type AgentDecider, type Config, type Person, type SourceGlobs } from './types.js';
import { isObject, posixPath } from './values.js';

const CANDIDATES = ['', '.github', 'docs'].flatMap((dir) =>
  ['.yml', '.yaml'].map((extension) => join(dir, CONFIG_FILE.replace(/\.yml$/, extension))),
);

const AGENT_CLIENTS = ['claude-code', 'codex', 'gemini-cli', 'copilot-cli'];

const POLICY_LATER = [
  'priority_min',
  'priority_max',
  'fallback',
  'decider',
  'answer_within',
  'require',
  'options_min',
  'language',
];

const LATER_RELEASES = [
  ['settings'],
  ...POLICY_LATER.map((field) => ['policies', '*', field]),
  ['templates'],
  ['hooks'],
  ['notify', 'run'],
  ['priorities', 'aliases'],
  ['people', '*', 'language'],
  ['people', '*', 'brief'],
  ['extends'],
];

const TEAM_KEY = /^x-/;
const DURATION = /^(\d+)([smhd])$/;
const UNIT_MS: Record<string, number> = { s: 1000, m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000 };

function quoting(key: TextKey) {
  return (issue: { input?: unknown }) => text(key, { value: JSON.stringify(issue.input) });
}

function matching(pattern: RegExp, key: TextKey) {
  return z.string({ error: quoting(key) }).regex(pattern, { error: quoting(key) });
}

const personKey = matching(/^[a-z0-9][a-z0-9_-]*$/, 'config.invalid_person_key');
const kind = matching(KIND_PATTERN, 'config.invalid_kind');
const MAX_WILDCARDS = 4;
const glob = z
  .string()
  .refine((pattern) => (pattern.match(/\*+/g) ?? []).length <= MAX_WILDCARDS, {
    error: (issue) => text('config.glob_wildcards', { value: JSON.stringify(issue.input), max: MAX_WILDCARDS }),
  });
const insideRepo = (path: string) => {
  const segments = posixPath(path).split('/');
  return win32.parse(path).root === '' && !path.startsWith('!') && !segments.includes('..');
};
const documents = z
  .array(glob.refine(insideRepo, { error: quoting('config.invalid_source') }))
  .min(1)
  .optional();
const duration = matching(DURATION, 'config.invalid_duration');

const channel = matching(/^[CG][A-Z0-9]+$/, 'config.invalid_channel');
const count = z
  .int({ error: quoting('config.invalid_count') })
  .min(1, { error: quoting('config.invalid_count') });

const confidence = z
  .number({ error: quoting('config.invalid_confidence') })
  .min(0, { error: quoting('config.invalid_confidence') })
  .max(1, { error: quoting('config.invalid_confidence') });

const agent = z.strictObject({
  name: z.string().optional(),
  owner: z.string(),
  roles: z.array(z.string()).min(1),
  run: z.array(z.string()).min(1).optional(),
  confirm: z.boolean().optional(),
  confidence_min: confidence.optional(),
  max_priority: z.enum(PRIORITIES).optional(),
  answer_within: duration.optional(),
  timeout: duration.optional(),
  max_open: count.optional(),
  max_per_day: count.optional(),
});

const policy = z.strictObject({
  match: z.strictObject({
    kind: kind.optional(),
    area: z.string().optional(),
    paths: z.array(glob).min(1).optional(),
  }),
  people_only: z.boolean().optional(),
});

const timing = { wait: duration.optional() };
const priority = z.strictObject(timing).optional();

export const fileSchema = z.strictObject({
  version: z.literal(1).optional(),
  people: z.record(
    personKey,
    z.strictObject({
      name: z.string().optional(),
      role: z.string().optional(),
      roles: z.array(z.string()).optional(),
      slack: z.string().optional(),
      github: z.string().optional(),
      email: z.string().optional(),
    }),
  ),
  agents: z.record(personKey, agent).optional(),
  areas: z
    .array(
      z.strictObject({
        name: z.string(),
        paths: z.array(glob).min(1),
        owner: z.string(),
        require_decision: z.boolean().optional(),
      }),
    )
    .optional(),
  roles: z.record(z.string(), z.array(kind)).optional(),
  default: z.string({
    error: (issue) => text(issue.input === undefined ? 'config.missing' : 'config.invalid_default'),
  }),
  notify: z
    .strictObject({
      via: z
        .enum(['local', 'slack'], {
          error: (issue) => (issue.input === 'command' ? text('config.later') : undefined),
        })
        .optional(),
      slack: z.strictObject({ channel: channel.optional() }).optional(),
    })
    .optional(),
  priorities: z
    .strictObject({
      fyi: z.strictObject({ ...timing, file: z.boolean().optional() }).optional(),
      'can-wait': priority,
      blocking: priority,
      urgent: priority,
    })
    .optional(),
  fallback: z
    .strictObject({
      mode: z.enum(['assume', 'wait']).optional(),
      after: duration.optional(),
      never_assume: z.array(kind).optional(),
    })
    .optional(),
  limits: z
    .strictObject({
      open_per_decider: count.optional(),
      allow_urgent: z.boolean().optional(),
      people_only: z.array(kind).optional(),
    })
    .optional(),
  policies: z.array(policy).optional(),
  ci: z
    .strictObject({ require_decisions: z.boolean().optional(), require_documented: z.boolean().optional() })
    .optional(),
  sources: z.strictObject({ adrs: documents, specs: documents }).optional(),
  decisions_dir: z
    .string()
    .refine((dir) => win32.parse(dir).root === '' && posix.normalize(posixPath(dir)).split('/')[0] !== '..', {
      error: quoting('config.invalid_path'),
    })
    .optional(),
});

type ConfigFile = z.infer<typeof fileSchema>;

const EXPECTED: Record<string, TextKey> = {
  array: 'config.expected_list',
  boolean: 'config.expected_boolean',
  object: 'config.expected_map',
  record: 'config.expected_map',
  string: 'config.expected_text',
};

const issueMessage: z.core.$ZodErrorMap = (issue) => {
  switch (issue.code) {
    case 'invalid_type':
      return text(issue.input === undefined ? 'config.missing' : (EXPECTED[issue.expected] ?? 'config.expected_text'));
    case 'invalid_value':
      return text('config.expected_one_of', { values: issue.values.join(', ') });
    case 'too_small':
      return text('config.empty_list');
    default:
      return undefined;
  }
};

export function parseDuration(value: string): number {
  const [, amount, unit] = DURATION.exec(value) ?? [];
  const ms = unit === undefined ? undefined : UNIT_MS[unit];
  if (ms === undefined) throw new NotMyCallError(quoting('config.invalid_duration')({ input: value }));
  return Number(amount) * ms;
}

function statOf(path: string): Promise<Stats | undefined> {
  return stat(path).catch(() => undefined);
}

async function gitRoot(cwd: string): Promise<string | undefined> {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if ((await statOf(join(dir, '.git'))) !== undefined) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

export async function repoRoot(cwd: string): Promise<string> {
  return (await gitRoot(cwd)) ?? resolve(cwd);
}

export async function findConfigFile(cwd: string): Promise<string | undefined> {
  const root = await repoRoot(cwd);
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    for (const candidate of CANDIDATES) {
      if ((await statOf(join(dir, candidate)))?.isFile()) return join(dir, candidate);
    }
    if (dir === root) return undefined;
  }
}

export async function loadConfig(cwd: string): Promise<Config> {
  const file = await findConfigFile(cwd);
  if (file === undefined) return soloConfig(await gitConfig(cwd, 'user.name'));
  const source = relative(await repoRoot(cwd), file).split(sep).join('/');
  return parseConfig(await readFile(file, 'utf8'), source);
}

export async function gitConfig(cwd: string, key: 'user.name' | 'user.email'): Promise<string | undefined> {
  try {
    const { stdout } = await promisify(execFile)('git', ['config', key], { cwd });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

export function keyFrom(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .replace(TEAM_KEY, 'x');
}

export function soloConfig(name?: string): Config {
  const fullName = name?.trim() ?? '';
  const key = keyFrom(fullName.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')) || DEFAULTS.soloPerson;
  const person: Person = fullName === '' ? { key, roles: [] } : { key, name: fullName, roles: [] };
  return { ...structuredClone(DEFAULTS.config), people: { [key]: person }, default: key };
}

interface StartingFile {
  people: Record<string, { name?: string; email?: string; github?: string }>;
  areas?: Array<{ name: string; owner: string; paths: string[] }>;
  default: string;
}

const asComment = (words: string) => words.replace(/^/gm, ' ');

/** A new NOTMYCALL.yml: a comment above each section, and one line for each person and each area. */
export function startingDocument({ people, areas = [], default: decider }: StartingFile): Document {
  const document = new Document({ version: 1, people, ...(areas.length === 0 ? {} : { areas }), default: decider });
  const comments: Record<string, string> = {
    version: asComment(text('init.config_intro')),
    areas: asComment(text('init.config_areas')),
    default: asComment(text('init.config_default')),
  };
  if (areas.length === 0) comments.default = `${asComment(text('init.config_areas_example'))}\n\n${comments.default}`;
  for (const { key, value } of isMap(document.contents) ? document.contents.items : []) {
    if (!isScalar(key)) continue;
    const section = String(key.value);
    key.commentBefore = comments[section];
    key.spaceBefore = section !== 'version';
    const entries = isMap(value) ? value.items.map((pair) => pair.value) : isSeq(value) ? value.items : [];
    for (const entry of entries) if (isMap(entry)) entry.flow = true;
  }
  return document;
}

export function whoAmI(config: Config, env: Record<string, string | undefined>, gitEmail: string | undefined): Person {
  const variable = `${ENV_PREFIX}USER`;
  const named = env[variable];
  if (named) {
    const person = Object.hasOwn(config.people, named) ? config.people[named] : undefined;
    if (person !== undefined) return person;
    const people = Object.keys(config.people).join(', ');
    throw new NotMyCallError(text('config.unknown_user', { variable, name: JSON.stringify(named), people }));
  }
  const people = Object.values(config.people);
  const email = gitEmail?.trim().toLowerCase();
  const byEmail = email ? people.find((person) => person.email?.toLowerCase() === email) : undefined;
  const me = byEmail ?? (people.length === 1 ? people[0] : undefined);
  if (me === undefined) throw new NotMyCallError(text('config.unknown_who', { variable }));
  return me;
}

export function parseConfig(content: string, source?: string): Config {
  const document = parseDocument(content);
  if (document.errors.length > 0) {
    throw invalid(
      document.errors.map((error) =>
        text('config.yaml_syntax', {
          line: error.linePos?.[0].line ?? 1,
          column: error.linePos?.[0].col ?? 1,
          reason: error.message.split(' at line ')[0] ?? error.code,
        }),
      ),
      source,
    );
  }
  const file = withoutTeamKeys(contentOf(document, source) ?? {});
  const result = fileSchema.safeParse(file, { error: issueMessage });
  const problems = [...(result.success ? [] : result.error.issues.flatMap(describe)), ...crossCheck(file)];
  if (!result.success || problems.length > 0) throw invalid(problems, source);
  return toConfig(result.data, source);
}

function contentOf(document: ReturnType<typeof parseDocument>, source: string | undefined): unknown {
  try {
    return document.toJS();
  } catch (error) {
    if (error instanceof ReferenceError) throw invalid([text('config.yaml_aliases')], source);
    throw error;
  }
}

function invalid(problems: string[], source: string | undefined): NotMyCallError {
  const hint = source === undefined ? undefined : text('config.invalid_file', { file: source });
  return new NotMyCallError(problems.join('\n'), hint);
}

function withoutTeamKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutTeamKeys);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !key.startsWith('x-'))
      .map(([key, entry]) => [key, withoutTeamKeys(entry)]),
  );
}

export function at(path: PropertyKey[], message: string): string {
  const location = path
    .map((segment, index) =>
      typeof segment === 'number' ? `[${segment}]` : `${index === 0 ? '' : '.'}${String(segment)}`,
    )
    .join('');
  return location === '' ? message : `${location}: ${message}`;
}

function describe(issue: z.core.$ZodIssue): string[] {
  if (issue.code === 'unrecognized_keys') {
    const known = keysAt(issue.path);
    return issue.keys.map((key) => {
      const path = [...issue.path, key];
      if (isLater(path)) return at(path, text('config.later'));
      if (path[0] === 'priorities' && key === 'file') return at(path, text('config.file_fyi_only'));
      const suggestion = closest(key, known);
      return at(
        path,
        suggestion === undefined
          ? text('config.unknown_key')
          : text('config.unknown_key_suggestion', { suggestion: JSON.stringify(suggestion) }),
      );
    });
  }
  if (issue.code === 'invalid_key') return [at(issue.path, issue.issues[0]?.message ?? issue.message)];
  return [at(issue.path, issue.message)];
}

function isLater(path: PropertyKey[]): boolean {
  return LATER_RELEASES.some(
    (pattern) =>
      pattern.length === path.length && pattern.every((segment, index) => segment === '*' || segment === path[index]),
  );
}

function keysAt(path: PropertyKey[]): string[] {
  let schema: z.core.$ZodType | undefined = fileSchema;
  for (const segment of path) {
    if (schema instanceof z.ZodOptional) schema = schema.unwrap();
    if (schema instanceof z.ZodObject) schema = schema.shape[String(segment)];
    else if (schema instanceof z.ZodRecord) schema = schema.valueType;
    else if (schema instanceof z.ZodArray) schema = schema.element;
  }
  if (schema instanceof z.ZodOptional) schema = schema.unwrap();
  return schema instanceof z.ZodObject ? Object.keys(schema.shape) : [];
}

function crossCheck(file: unknown): string[] {
  if (!isObject(file)) return [];
  const problems: string[] = [];
  const { areas, roles } = file;
  const people = isObject(file.people) ? file.people : {};
  const agents = isObject(file.agents) ? file.agents : {};
  const keys = Object.keys(people);

  const checkPerson = (value: unknown, path: PropertyKey[]) => {
    if (!isObject(file.people) || typeof value !== 'string' || keys.includes(value)) return;
    const name = JSON.stringify(value);
    const agent = Object.hasOwn(agents, value);
    problems.push(at(path, agent ? text('config.agent_not_person', { name }) : unknown('person', value, keys)));
  };

  for (const [key, agent] of Object.entries(agents)) {
    if (!isObject(agent)) continue;
    const path = ['agents', key];
    if (Object.hasOwn(people, key)) {
      problems.push(at(path, text('config.agent_in_people', { name: JSON.stringify(key) })));
    }
    if (key === DEFAULTS.askedBy) problems.push(at(path, text('config.agent_reserved', { name: JSON.stringify(key) })));
    checkPerson(agent.owner, [...path, 'owner']);
    if (agent.run === undefined && agent.timeout !== undefined) {
      problems.push(at([...path, 'timeout'], text('config.timeout_without_run')));
    }
    if (agent.run !== undefined && agent.answer_within !== undefined) {
      problems.push(at([...path, 'answer_within'], text('config.answer_within_with_run')));
    }
    if (roles !== undefined && !isObject(roles)) continue;
    const listed = Object.keys(roles ?? {});
    (Array.isArray(agent.roles) ? agent.roles : []).forEach((role: unknown, index) => {
      if (typeof role === 'string' && !listed.includes(role)) {
        problems.push(at([...path, 'roles', index], unknown('role', role, listed)));
      }
    });
  }

  const areaNames = (Array.isArray(areas) ? areas : []).flatMap((area: unknown) =>
    isObject(area) && typeof area.name === 'string' ? [area.name] : [],
  );
  (Array.isArray(file.policies) ? file.policies : []).forEach((policy: unknown, index) => {
    const area = isObject(policy) && isObject(policy.match) ? policy.match.area : undefined;
    if (typeof area === 'string' && !areaNames.includes(area)) {
      problems.push(at(['policies', index, 'match', 'area'], unknown('area', area, areaNames)));
    }
  });

  const names = new Map<unknown, number>();
  (Array.isArray(areas) ? areas : []).forEach((area: unknown, index) => {
    if (!isObject(area)) return;
    checkPerson(area.owner, ['areas', index, 'owner']);
    const first = names.get(area.name);
    if (first !== undefined) {
      const name = JSON.stringify(area.name);
      problems.push(at(['areas', index, 'name'], text('config.duplicate_area', { name, index: first })));
    } else if (typeof area.name === 'string') {
      names.set(area.name, index);
    }
  });

  checkPerson(file.default, ['default']);

  const notify = isObject(file.notify) ? file.notify : {};
  if (notify.via === 'slack') {
    for (const [key, person] of Object.entries(people)) {
      if (isObject(person) && person.slack === undefined) {
        problems.push(at(['people', key, 'slack'], text('config.missing_slack_id')));
      }
    }
    if (!isObject(notify.slack) || notify.slack.channel === undefined) {
      problems.push(at(['notify', 'slack', 'channel'], text('config.missing_channel')));
    }
  }

  const owners = new Map<unknown, string>();
  for (const [role, kinds] of Object.entries(isObject(roles) ? roles : {})) {
    const held = [...Object.values(people), ...Object.values(agents)].some(
      (entry) => isObject(entry) && (entry.role === role || (Array.isArray(entry.roles) && entry.roles.includes(role))),
    );
    if (isObject(file.people) && !held) problems.push(at(['roles', role], text('config.not_held')));
    (Array.isArray(kinds) ? kinds : []).forEach((kindName: unknown, index) => {
      const owner = owners.get(kindName);
      if (owner !== undefined && owner !== role) {
        const kind = JSON.stringify(kindName);
        problems.push(at(['roles', role, index], text('config.duplicate_kind', { kind, role: owner })));
      } else {
        owners.set(kindName, role);
      }
    });
  }
  return problems;
}

function unknown(what: 'person' | 'area' | 'role', value: string, known: string[]): string {
  const name = JSON.stringify(value);
  const suggestion = closest(value, known);
  if (suggestion === undefined) return text(`config.unknown_${what}`, { name });
  return text(`config.unknown_${what}_suggestion`, { name, suggestion: JSON.stringify(suggestion) });
}

export function closest(word: string, candidates: string[]): string | undefined {
  let best: { candidate: string; distance: number } | undefined;
  const tolerance = Math.max(1, Math.floor(word.length / 3));
  for (const candidate of candidates) {
    const distance = editDistance(word, candidate);
    if (distance <= tolerance && (best === undefined || distance < best.distance)) best = { candidate, distance };
  }
  return best?.candidate;
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current.push(Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, substitution));
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

type AgentEntry = NonNullable<ConfigFile['agents']>[string];

function toAgent(key: string, entry: AgentEntry, openPerDecider: number): AgentDecider {
  const { name, owner, roles, run, confirm, confidence_min, max_priority } = entry;
  const { answer_within, timeout, max_open, max_per_day } = entry;
  const defaults = DEFAULTS.agentDecider;
  return {
    key,
    ...(name === undefined ? {} : { name }),
    owner,
    ...(run === undefined ? {} : { run }),
    roles,
    confirm: confirm ?? defaults.confirm,
    confidenceMin: confidence_min ?? defaults.confidenceMin,
    maxPriority: max_priority ?? defaults.maxPriority,
    answerWithinMs: answer_within === undefined ? defaults.answerWithinMs : parseDuration(answer_within),
    timeoutMs: timeout === undefined ? defaults.timeoutMs : parseDuration(timeout),
    maxOpen: max_open ?? openPerDecider,
    maxPerDay: max_per_day ?? defaults.maxPerDay,
  };
}

function toConfig(file: ConfigFile, source: string | undefined): Config {
  const defaults = structuredClone(DEFAULTS.config);
  const openPerDecider = file.limits?.open_per_decider ?? defaults.limits.openPerDecider;
  const people = Object.fromEntries(
    Object.entries(file.people).map(([key, entry]): [string, Person] => {
      const { role, roles = [], ...rest } = entry;
      return [
        key,
        {
          key,
          ...rest,
          roles: role === undefined ? roles : [role, ...roles],
        },
      ];
    }),
  );
  return {
    ...defaults,
    people,
    ...(file.agents === undefined
      ? {}
      : {
          agents: Object.fromEntries(
            Object.entries(file.agents).map(([key, entry]) => [key, toAgent(key, entry, openPerDecider)]),
          ),
        }),
    areas:
      file.areas?.map(({ require_decision, ...area }) => ({
        ...area,
        ...(require_decision === undefined ? {} : { requireDecision: require_decision }),
      })) ?? defaults.areas,
    roles: file.roles ?? defaults.roles,
    default: file.default,
    ...(file.ci === undefined ? {} : { ci: toCi(file.ci) }),
    notify: {
      via: file.notify?.via ?? defaults.notify.via,
      ...(file.notify?.slack?.channel === undefined ? {} : { slack: { channel: file.notify.slack.channel } }),
    },
    priorities: Object.fromEntries(
      PRIORITIES.map((name) => {
        const given = file.priorities?.[name];
        const notes = given !== undefined && 'file' in given ? given.file : undefined;
        return [
          name,
          {
            waitMs: given?.wait === undefined ? defaults.priorities[name].waitMs : parseDuration(given.wait),
            ...(notes === undefined ? {} : { file: notes }),
          },
        ];
      }),
    ) as Config['priorities'],
    limits: {
      openPerDecider,
      allowUrgent: file.limits?.allow_urgent ?? defaults.limits.allowUrgent,
      ...(file.limits?.people_only === undefined ? {} : { peopleOnly: file.limits.people_only }),
    },
    fallback: {
      mode: file.fallback?.mode ?? defaults.fallback.mode,
      afterMs: file.fallback?.after === undefined ? defaults.fallback.afterMs : parseDuration(file.fallback.after),
      neverAssume: file.fallback?.never_assume ?? defaults.fallback.neverAssume,
    },
    policies:
      file.policies?.map(({ match, people_only }) => ({
        match,
        ...(people_only === undefined ? {} : { peopleOnly: people_only }),
      })) ?? defaults.policies,
    decisionsDir:
      file.decisions_dir === undefined
        ? defaults.decisionsDir
        : posix.normalize(posixPath(file.decisions_dir)).replace(/\/$/, ''),
    ...(file.sources === undefined ? {} : { sources: toGlobs(file.sources) }),
    ...(source === undefined ? {} : { source }),
  };
}

function toCi({ require_decisions, require_documented }: NonNullable<ConfigFile['ci']>): Config['ci'] {
  return {
    ...(require_decisions === undefined ? {} : { requireDecisions: require_decisions }),
    ...(require_documented === undefined ? {} : { requireDocumented: require_documented }),
  };
}

function toGlobs({ adrs = [], specs = [] }: NonNullable<ConfigFile['sources']>): SourceGlobs {
  const plain = (globs: string[]) => globs.map((pattern) => posixPath(pattern));
  return { adrs: plain(adrs), specs: plain(specs) };
}

export function peopleOnlyKinds(config: Config): string[] {
  return config.limits.peopleOnly ?? config.fallback.neverAssume;
}

export function configWarnings(config: Config): string[] {
  const warnings: string[] = [];
  const guarded = peopleOnlyKinds(config).length > 0 || config.policies.some((policy) => policy.peopleOnly);
  if (Object.keys(config.agents ?? {}).length > 0 && !guarded) {
    warnings.push(at(['agents'], text('config.nothing_people_only')));
  }
  const answering = new Map<string, string>();
  for (const agent of Object.values(config.agents ?? {})) {
    if (AGENT_CLIENTS.includes(agent.key)) {
      warnings.push(at(['agents', agent.key], text('config.agent_client_name', { name: JSON.stringify(agent.key) })));
    }
    agent.roles.forEach((role, index) => {
      const pair = JSON.stringify([agent.owner, role]);
      const first = answering.get(pair) ?? agent.key;
      answering.set(pair, first);
      if (first === agent.key) return;
      const words = { first, role, owner: agent.owner };
      warnings.push(at(['agents', agent.key, 'roles', index], text('config.shared_role', words)));
    });
    if (!agent.confirm && PRIORITIES.indexOf(agent.maxPriority) > PRIORITIES.indexOf('can-wait')) {
      const words = { owner: agent.owner, priority: agent.maxPriority };
      warnings.push(at(['agents', agent.key, 'confirm'], text('config.unconfirmed_above_can_wait', words)));
    }
  }
  return warnings;
}
