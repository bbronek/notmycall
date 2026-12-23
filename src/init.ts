import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { InMemoryTransport, type JSONRPCMessage } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type CodeownersFile, type CodeownersRule, readCodeowners, toConfig } from './codeowners.js';
import {
  findConfigFile,
  gitConfig,
  loadConfig,
  parseConfig,
  repoRoot,
  soloConfig,
  startingDocument,
} from './config.js';
import { DEFAULTS } from './defaults.js';
import { createServer, type ServerOptions } from './mcp.js';
import { BIN, CONFIG_FILE, ENV_PREFIX, PACKAGE } from './names.js';
import { findSourceFolders, sourcesSection } from './source-folders.js';
import { refuseLinkOut } from './state.js';
import { text } from './texts.js';
import { connectSlack, type SlackConnector, TOKEN_VARIABLE } from './transports/slack.js';
import { trustStatus } from './trust.js';
import { type AgentDecider, type Config, NotMyCallError, type SourceGlobs } from './types.js';
import { isObject } from './values.js';

interface InitOptions {
  from?: 'CODEOWNERS';
  preset?: string;
  force?: boolean;
  rules?: boolean;
  mcp?: boolean;
  agents?: AgentName[];
}

interface InitFile {
  file: string;
  action: 'created' | 'updated' | 'kept';
}

export type AgentName = 'codex' | 'cursor' | 'gemini' | 'kiro' | 'opencode' | 'roo' | 'windsurf' | 'zed';

interface AgentSetup {
  label: string;
  marker: string;
  file: string;
  format: 'json' | 'toml';
  merge: boolean;
  servers: readonly string[];
  entry?: (server: ServerEntry) => unknown;
}

interface ServerEntry {
  command: string;
  args: string[];
}

interface ByHand {
  agent: AgentName;
  reason: 'not-edited' | 'not-json';
  entry: string;
}

interface InitResult {
  files: InitFile[];
  codeowners?: { file: string; guard: string[] };
  /** The specs and ADRs that the config it wrote names. */
  sources?: SourceGlobs;
  found?: AgentName[];
  byHand?: ByHand[];
}

type CheckName = 'config' | 'rules' | 'mcp' | 'server' | 'slack' | AgentName | `agents.${string}`;

type DoctorCheck = { check: CheckName; ok: true } | { check: CheckName; ok: false; fix: string };

type Clock = Pick<ServerOptions, 'now' | 'sleep'>;

export interface DoctorOptions extends Clock {
  slack?: SlackConnector;
  /** Where agent deciders' commands are looked up. Defaults to this process's. */
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
}

interface DoctorResult {
  ok: boolean;
  checks: DoctorCheck[];
  /** What a person may want to add. Nothing is wrong without it. */
  suggestions?: string[];
}

const RULES_START = `<!-- ${PACKAGE}:start -->`;
const RULES_END = `<!-- ${PACKAGE}:end -->`;
const AGENT_RULES = 'AGENTS.md';
const CLAUDE_RULES = 'CLAUDE.md';
const MCP_FILE = '.mcp.json';
const PRESET_EXTENSION = '.yml';

export const PRESETS = fileURLToPath(new URL('../presets/', import.meta.url));

const SERVER: ServerEntry = { command: BIN, args: ['mcp'] };
const MCP_SERVERS = { format: 'json', merge: true, servers: ['mcpServers'] } as const;

export const AGENTS: Record<AgentName, AgentSetup> = {
  codex: {
    label: 'Codex CLI',
    marker: '.codex/',
    file: '.codex/config.toml',
    format: 'toml',
    merge: false,
    servers: ['mcp_servers'],
  },
  cursor: { label: 'Cursor', marker: '.cursor/', file: '.cursor/mcp.json', ...MCP_SERVERS },
  gemini: { label: 'Gemini CLI', marker: '.gemini/', file: '.gemini/settings.json', ...MCP_SERVERS },
  kiro: { label: 'Kiro', marker: '.kiro/', file: '.kiro/settings/mcp.json', ...MCP_SERVERS },
  opencode: {
    label: 'OpenCode',
    marker: 'opencode.json',
    file: 'opencode.json',
    format: 'json',
    merge: true,
    servers: ['mcp', 'servers'],
    entry: ({ command, args }) => ({ type: 'local', command: [command, ...args] }),
  },
  roo: { label: 'Roo Code', marker: '.roo/', file: '.roo/mcp.json', ...MCP_SERVERS },
  windsurf: {
    label: 'Windsurf',
    marker: '.windsurf/',
    file: '~/.config/devin/mcp_config.json, or %AppData%\\devin\\mcp_config.json on Windows',
    format: 'json',
    merge: false,
    servers: ['mcpServers'],
  },
  zed: {
    label: 'Zed',
    marker: '.zed/',
    file: 'its settings file',
    format: 'json',
    merge: false,
    servers: ['context_servers'],
  },
};

const mcpFile = z.looseObject({ mcpServers: z.record(z.string(), z.unknown()).optional() });
const toolList = z.object({ result: z.object({ tools: z.array(z.unknown()) }) });

const TOKEN_REFUSED = new Set(['account_inactive', 'invalid_auth', 'not_authed', 'token_expired', 'token_revoked']);

interface Change {
  path: string;
  current: string | undefined;
  next: string | undefined;
}

async function read(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function exists(root: string, path: string): Promise<boolean> {
  const found = await stat(join(root, ...path.split('/'))).catch(() => undefined);
  return found !== undefined && (!path.endsWith('/') || found.isDirectory());
}

type Json = Record<string, unknown>;

function parseObject(content: string): Json | undefined {
  try {
    const value: unknown = JSON.parse(content.replace(/^\uFEFF/, ''));
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function getIn(value: unknown, keys: readonly string[]): unknown {
  return keys.reduce((inner, key) => (isObject(inner) ? inner[key] : undefined), value);
}

function setIn(object: Json, [key, ...rest]: readonly string[], value: unknown): Json | undefined {
  if (key === undefined) return undefined;
  if (rest.length === 0) return { ...object, [key]: value };
  const inner = object[key] ?? {};
  const next = isObject(inner) ? setIn(inner, rest, value) : undefined;
  return next === undefined ? undefined : { ...object, [key]: next };
}

function agentPath(root: string, setup: AgentSetup): string {
  return join(root, ...setup.file.split('/'));
}

function printedEntry(setup: AgentSetup, server: ServerEntry): string {
  const entry = setup.entry?.(server) ?? server;
  if (setup.format === 'json') return JSON.stringify(setIn({}, [...setup.servers, PACKAGE], entry), null, 2);
  const value = (item: unknown) =>
    Array.isArray(item) ? `[${item.map((part) => JSON.stringify(part)).join(', ')}]` : JSON.stringify(item);
  const pairs = Object.entries(entry).map(([key, item]) => `${key} = ${value(item)}`);
  return [`[${[...setup.servers, PACKAGE].join('.')}]`, ...pairs].join('\n');
}

async function agentChange(root: string, setup: AgentSetup, server: ServerEntry, force: boolean) {
  const path = agentPath(root, setup);
  const current = await read(path);
  const file = current === undefined ? {} : parseObject(current);
  const keys = [...setup.servers, PACKAGE];
  const entry = setup.entry?.(server) ?? server;
  const merged = file === undefined ? undefined : setIn(file, keys, entry);
  if (merged === undefined) return undefined;
  const existing = getIn(file, keys);
  const keep = existing !== undefined && (!force || isDeepStrictEqual(existing, entry));
  const next = keep ? undefined : `${JSON.stringify(merged, null, 2)}\n`.replaceAll('\n', lineEnding(current));
  return { path, current, next };
}

async function hasEntry(root: string, setup: AgentSetup): Promise<boolean> {
  const content = await read(agentPath(root, setup));
  const file = content === undefined ? undefined : parseObject(content);
  return getIn(file, [...setup.servers, PACKAGE]) !== undefined;
}

async function foundAgents(root: string, chosen: Set<AgentName>): Promise<AgentName[]> {
  const found: AgentName[] = [];
  for (const [name, setup] of Object.entries(AGENTS) as Array<[AgentName, AgentSetup]>) {
    if (chosen.has(name) || !(await exists(root, setup.marker))) continue;
    if (!setup.merge || !(await hasEntry(root, setup))) found.push(name);
  }
  return found;
}

async function change(path: string, edit: (current: string | undefined) => string | undefined): Promise<Change> {
  const current = await read(path);
  return { path, current, next: edit(current) };
}

function lineEnding(content: string | undefined): string {
  return content?.includes('\r\n') ? '\r\n' : '\n';
}

function soloFile(name: string | undefined): string {
  const config = soloConfig(name);
  const key = config.default;
  const person = config.people[key]!;
  const people = { [key]: person.name === undefined ? {} : { name: person.name } };
  return startingDocument({ people, default: key }).toString();
}

export async function listPresets(dir = PRESETS): Promise<string[]> {
  const files = await readdir(dir);
  return files
    .filter((file) => file.endsWith(PRESET_EXTENSION))
    .map((file) => file.slice(0, -PRESET_EXTENSION.length))
    .sort();
}

async function readPreset(name: string, dir: string): Promise<string> {
  const presets = await listPresets(dir);
  if (!presets.includes(name)) {
    throw new NotMyCallError(text('init.preset_unknown', { presets: presets.join(', '), value: name }));
  }
  return readFile(join(dir, `${name}${PRESET_EXTENSION}`), 'utf8');
}

async function startingFile(root: string, codeowners: CodeownersFile | undefined): Promise<string> {
  const user = await gitConfig(root, 'user.name');
  return codeowners === undefined ? soloFile(user) : toConfig(codeowners.rules, user);
}

function withSources(config: string, sources: SourceGlobs | undefined): string {
  return sources === undefined ? config : `${config}\n${sourcesSection(sources)}`;
}

function guardLines(rules: CodeownersRule[], configFile: string, decisionsDir: string): string[] {
  const guarded = new Set(rules.map(({ pattern }) => pattern.replace(/^\//, '').replace(/\/(\*\*)?$/, '')));
  const wanted = [
    { path: configFile, pattern: `/${configFile}` },
    { path: decisionsDir, pattern: `/${decisionsDir}/` },
  ];
  const patterns = wanted.filter(({ path }) => !guarded.has(path)).map(({ pattern }) => pattern);
  const owners = rules.findLast(({ pattern }) => pattern === '*')?.owners ?? [];
  const width = Math.max(...patterns.map((pattern) => pattern.length));
  const named = owners.length === 0 ? text('init.guard_owner') : owners.join(' ');
  return patterns.map((pattern) => `${pattern.padEnd(width)}  ${named}`);
}

function findRules(content: string): { start: number; end: number } | undefined {
  const end = content.indexOf(RULES_END, content.indexOf(RULES_START));
  const start = end === -1 ? -1 : content.lastIndexOf(RULES_START, end);
  return start === -1 ? undefined : { start, end: end + RULES_END.length };
}

function withRules(content: string): string {
  const eol = lineEnding(content);
  const block = [RULES_START, text('init.rules'), RULES_END].join('\n').replaceAll('\n', eol);
  const found = findRules(content);
  if (found !== undefined) return content.slice(0, found.start) + block + content.slice(found.end);
  if (content === '') return `${block}${eol}`;
  return `${content}${content.endsWith('\n') ? '' : eol}${eol}${block}${eol}`;
}

function parseMcpFile(content: string): z.infer<typeof mcpFile> {
  try {
    return mcpFile.parse(JSON.parse(content.replace(/^\uFEFF/, '')));
  } catch {
    throw new NotMyCallError(text('init.mcp_invalid', { file: MCP_FILE, bin: BIN }));
  }
}

function withServer(content: string | undefined, server: ServerEntry, force: boolean): string | undefined {
  const file = content === undefined ? {} : parseMcpFile(content);
  const entry = file.mcpServers?.[PACKAGE];
  if (entry !== undefined && (!force || isDeepStrictEqual(entry, server))) return undefined;
  const next = { ...file, mcpServers: { ...file.mcpServers, [PACKAGE]: server } };
  return `${JSON.stringify(next, null, 2)}\n`.replaceAll('\n', lineEnding(content));
}

export async function runInit(cwd: string, options: InitOptions = {}, presets = PRESETS): Promise<InitResult> {
  const { from, preset, force = false, rules = true, mcp = true } = options;
  if (from !== undefined && preset !== undefined) throw new NotMyCallError(text('init.preset_and_from'));
  const chosen = new Set(options.agents);
  const root = await repoRoot(cwd);
  const codeowners = await readCodeowners(root);
  if (from !== undefined && codeowners === undefined) {
    throw new NotMyCallError(text('init.codeowners_missing'), text('init.codeowners_missing_fix', { bin: BIN }));
  }
  const start = preset === undefined ? undefined : await readPreset(preset, presets);
  const existing = await findConfigFile(root);
  const sources = existing === undefined || force ? findSourceFolders(root) : undefined;
  const written =
    existing === undefined || force
      ? withSources(start ?? (await startingFile(root, from === undefined ? undefined : codeowners)), sources)
      : undefined;
  const { decisionsDir } = written === undefined ? await loadConfig(root) : parseConfig(written);

  const changes = [await change(existing ?? join(root, CONFIG_FILE), () => written)];
  if (rules) {
    changes.push(await change(join(root, AGENT_RULES), (current) => withRules(current ?? '')));
    // Claude Code reads AGENTS.md only when there is no CLAUDE.md, so an existing CLAUDE.md gets the rules too.
    const claude = await change(join(root, CLAUDE_RULES), (current) =>
      current === undefined ? undefined : withRules(current),
    );
    if (claude.current !== undefined) changes.push(claude);
  }
  if (mcp) changes.push(await change(join(root, MCP_FILE), (current) => withServer(current, SERVER, force)));
  const byHand: ByHand[] = [];
  for (const name of chosen) {
    const setup = AGENTS[name];
    const edit = setup.merge ? await agentChange(root, setup, SERVER, force) : undefined;
    if (edit !== undefined) {
      changes.push(edit);
    } else {
      byHand.push({ agent: name, reason: setup.merge ? 'not-json' : 'not-edited', entry: printedEntry(setup, SERVER) });
    }
  }
  const readme = text('init.decisions_readme', { bin: BIN, config: CONFIG_FILE });
  changes.push(
    await change(join(root, decisionsDir, 'README.md'), (current) =>
      current === undefined || force ? readme : undefined,
    ),
  );

  const writes = ({ current, next }: Change) => next !== undefined && next !== current;
  for (const { path } of changes.filter(writes)) refuseLinkOut(root, path);
  const files: InitFile[] = [];
  for (const { path, current, next } of changes) {
    const file = relative(root, path).split(sep).join('/');
    if (next === undefined || next === current) {
      files.push({ file, action: 'kept' });
      continue;
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, next);
    files.push({ file, action: current === undefined ? 'created' : 'updated' });
  }
  const result: InitResult = { files };
  if (sources !== undefined) result.sources = sources;
  if (codeowners !== undefined) {
    result.codeowners = { file: codeowners.file, guard: guardLines(codeowners.rules, files[0]!.file, decisionsDir) };
  }
  const found = await foundAgents(root, chosen);
  if (found.length > 0) result.found = found;
  if (byHand.length > 0) result.byHand = byHand;
  return result;
}

const passed = (check: CheckName): DoctorCheck => ({ check, ok: true });
const failed = (check: CheckName, fix: string): DoctorCheck => ({ check, ok: false, fix });
const addedByInit = (missing: string) => `${missing} ${text('doctor.run_init', { bin: BIN })}`;

async function checkConfig(cwd: string): Promise<{ result: DoctorCheck; config?: Config }> {
  if ((await findConfigFile(cwd)) === undefined) {
    return { result: failed('config', addedByInit(text('doctor.config_missing', { file: CONFIG_FILE }))) };
  }
  try {
    return { result: passed('config'), config: await loadConfig(cwd) };
  } catch (error) {
    if (!(error instanceof NotMyCallError)) throw error;
    return { result: failed('config', error.explained) };
  }
}

async function checkRules(root: string): Promise<DoctorCheck> {
  const claude = await read(join(root, CLAUDE_RULES));
  const files: Array<[string, string | undefined]> = [
    [AGENT_RULES, await read(join(root, AGENT_RULES))],
    ...(claude === undefined ? [] : [[CLAUDE_RULES, claude] as [string, string]]),
  ];
  const fixes = files
    .filter(([, content]) => content === undefined || findRules(content) === undefined)
    .map(([file]) => addedByInit(text('doctor.rules_missing', { file, name: PACKAGE })));
  return fixes.length === 0 ? passed('rules') : failed('rules', fixes.join(' '));
}

async function checkMcp(root: string): Promise<DoctorCheck> {
  const content = await read(join(root, MCP_FILE));
  let servers: Record<string, unknown> | undefined;
  try {
    servers = content === undefined ? undefined : parseMcpFile(content).mcpServers;
  } catch (error) {
    return failed('mcp', (error as NotMyCallError).message);
  }
  if (servers?.[PACKAGE] === undefined) {
    return failed('mcp', addedByInit(text('doctor.mcp_missing', { file: MCP_FILE, name: PACKAGE })));
  }
  return passed('mcp');
}

async function checkAgents(root: string): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  for (const [name, setup] of Object.entries(AGENTS) as Array<[AgentName, AgentSetup]>) {
    const content = setup.merge ? await read(agentPath(root, setup)) : undefined;
    if (content === undefined) continue;
    const file = parseObject(content);
    const keys = [...setup.servers, PACKAGE];
    const vars = { file: setup.file, name: PACKAGE, agent: name, bin: BIN };
    if (file === undefined || setIn(file, keys, {}) === undefined) {
      checks.push(failed(name, text('doctor.agent_unreadable', vars)));
    } else {
      checks.push(getIn(file, keys) === undefined ? failed(name, text('doctor.agent_missing', vars)) : passed(name));
    }
  }
  return checks;
}

function agentKeysIn(entry: unknown): string[] {
  if (!isObject(entry)) return [];
  const argv = [entry.args, entry.command].flatMap((value) =>
    Array.isArray(value) ? value.filter((arg): arg is string => typeof arg === 'string') : [],
  );
  const flagged = argv.flatMap((arg, index) => {
    if (arg === '--agent') return [argv[index + 1]];
    return arg.startsWith('--agent=') ? [arg.slice('--agent='.length)] : [];
  });
  const set = [entry.env, entry.environment].map((env) => getIn(env, [`${ENV_PREFIX}AGENT`]));
  return [...flagged, ...set].filter((key): key is string => typeof key === 'string' && key !== '');
}

/** The agent decider keys that an MCP entry in this repo starts the server as. */
async function deciderSessions(root: string): Promise<Set<string>> {
  const files: Array<[string, readonly string[]]> = [
    [MCP_FILE, ['mcpServers']],
    ...Object.values(AGENTS)
      .filter(({ merge }) => merge)
      .map(({ file, servers }): [string, readonly string[]] => [file, servers]),
  ];
  const keys = new Set<string>();
  for (const [file, servers] of files) {
    const content = await read(join(root, ...file.split('/')));
    const entries = content === undefined ? undefined : getIn(parseObject(content), servers);
    if (!isObject(entries)) continue;
    for (const key of Object.values(entries).flatMap(agentKeysIn)) keys.add(key);
  }
  return keys;
}

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined))?.isFile() === true;
}

/** Looks a command up as the system would start it: by its path, or else on PATH, with PATHEXT on Windows. */
async function findCommand(
  command: string,
  root: string,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
): Promise<boolean> {
  const windows = platform === 'win32';
  const named = windows ? /[\\/]/.test(command) : command.includes('/');
  const path = windows ? Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1] : env.PATH;
  const dirs = isAbsolute(command) || named ? [root] : (path ?? '').split(windows ? ';' : ':').filter(Boolean);
  const extensions = windows ? ['', ...(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';')] : [''];
  for (const dir of dirs) {
    for (const extension of extensions) if (await isFile(resolve(dir, `${command}${extension}`))) return true;
  }
  return false;
}

async function checkDeciders(
  root: string,
  config: Config,
  options: Required<Pick<DoctorOptions, 'env' | 'platform'>>,
): Promise<DoctorCheck[]> {
  const approvals = new Map((await trustStatus(config, root)).map((entry) => [entry.agent, entry]));
  const sessions = await deciderSessions(root);
  const check = async (agent: AgentDecider): Promise<DoctorCheck> => {
    const name = `agents.${agent.key}` as const;
    const vars = { agent: agent.key, file: CONFIG_FILE, bin: BIN };
    const approval = approvals.get(agent.key);
    if (approval === undefined) {
      return sessions.has(agent.key) ? passed(name) : failed(name, text('doctor.decider_session', vars));
    }
    if (approval.state !== 'trusted') {
      const key = approval.state === 'new' ? 'doctor.decider_untrusted' : 'doctor.decider_changed';
      return failed(name, text(key, { ...vars, entry: approval.name }));
    }
    const [command = ''] = approval.run;
    if (await findCommand(command, root, options.env, options.platform)) return passed(name);
    return failed(name, text('doctor.decider_command', { ...vars, command }));
  };
  const checks: DoctorCheck[] = [];
  for (const agent of Object.values(config.agents ?? {})) checks.push(await check(agent));
  return checks;
}

async function listTools(cwd: string, clock: Clock): Promise<JSONRPCMessage> {
  const server = await createServer({ cwd, ...clock });
  const [client, transport] = InMemoryTransport.createLinkedPair();
  const answer = new Promise<JSONRPCMessage>((resolve) => {
    client.onmessage = resolve;
  });
  try {
    await server.connect(transport);
    await client.send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    return await answer;
  } finally {
    await server.close();
  }
}

async function checkServer(cwd: string, clock: Clock): Promise<DoctorCheck> {
  const limitMs = DEFAULTS.doctor.serverStartMs;
  let cancel = () => {};
  const timeout = new Promise<undefined>((resolve) => {
    const timer = setTimeout(resolve, limitMs);
    cancel = () => clearTimeout(timer);
  });
  try {
    const answer = await Promise.race([listTools(cwd, clock), timeout]);
    if (answer === undefined) {
      return failed('server', text('doctor.server_slow', { seconds: limitMs / 1000, bin: BIN }));
    }
    if (toolList.safeParse(answer).success) return passed('server');
    return failed('server', text('doctor.server_error', { reason: JSON.stringify(answer), bin: BIN }));
  } catch (error) {
    return failed('server', text('doctor.server_error', { reason: (error as Error).message, bin: BIN }));
  } finally {
    cancel();
  }
}

function slackError(error: unknown): string | undefined {
  const { code, data } = error as { code?: unknown; data?: { error?: unknown } };
  return code === 'slack_webapi_platform_error' && typeof data?.error === 'string' ? data.error : undefined;
}

async function checkSlack(channel: string, connect: SlackConnector): Promise<DoctorCheck> {
  try {
    const slack = await connect();
    await slack.auth.test();
    await slack.conversations.history({ channel, limit: 1 });
    return passed('slack');
  } catch (error) {
    if (error instanceof NotMyCallError) return failed('slack', error.explained);
    const code = slackError(error);
    if (code !== undefined && TOKEN_REFUSED.has(code)) {
      return failed('slack', text('doctor.slack_token', { variable: TOKEN_VARIABLE, error: code }));
    }
    switch (code) {
      case 'channel_not_found':
        return failed('slack', text('doctor.slack_channel', { channel, file: CONFIG_FILE }));
      case 'not_in_channel':
        return failed('slack', text('doctor.slack_not_in_channel', { channel, bin: BIN }));
      case 'missing_scope':
        return failed('slack', text('doctor.slack_scope'));
      default:
        return failed('slack', text('doctor.slack_error', { channel, reason: (error as Error).message, bin: BIN }));
    }
  }
}

function suggestSources(root: string, { source: file, sources }: Config): string[] {
  const found = file === undefined || sources !== undefined ? undefined : findSourceFolders(root);
  return found === undefined ? [] : [`${text('doctor.sources', { file: file! })}\n\n${sourcesSection(found).trimEnd()}`];
}

export async function runDoctor(cwd: string, options: DoctorOptions): Promise<DoctorResult> {
  const { now, sleep, slack = () => connectSlack(undefined), env = process.env, platform = process.platform } = options;
  const root = await repoRoot(cwd);
  const { result, config } = await checkConfig(cwd);
  const checks = [
    result,
    await checkRules(root),
    await checkMcp(root),
    ...(await checkAgents(root)),
    await checkServer(cwd, { now, sleep }),
    ...(config === undefined ? [] : await checkDeciders(root, config, { env, platform })),
  ];
  const channel = config?.notify.via === 'slack' ? config.notify.slack?.channel : undefined;
  if (channel !== undefined) checks.push(await checkSlack(channel, slack));
  const suggestions = config === undefined ? [] : suggestSources(root, config);
  return { ok: checks.every(({ ok }) => ok), checks, ...(suggestions.length === 0 ? {} : { suggestions }) };
}
