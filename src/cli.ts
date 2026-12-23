#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, posix, relative, resolve as resolvePath, win32 } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { commandLine, DEPTH_VARIABLE } from './adapters.js';
import { draftAdr, writeDraft } from './adr-draft.js';
import { checkAgentAnswer } from './agents/answer.js';
import { AGENT_TRANSPORT } from './agents/inbox.js';
import {
  type BranchCheck,
  checkBranch,
  defaultBase,
  failsStrict,
  type SlackProof,
  requiredAreas,
  type UndecidedArea,
  undecidedAreas,
  verifySlack,
} from './ci.js';
import {
  closest,
  configWarnings,
  findConfigFile,
  gitConfig,
  loadConfig,
  repoRoot,
  whoAmI,
} from './config.js';
import { documentLine, undocumented } from './completion.js';
import { dated, sourceDocuments, sourcesForAgent } from './consult.js';
import { DecisionLog, renderDecision } from './decisions.js';
import { DEFAULTS } from './defaults.js';
import { Engine, type SyncResult } from './engine.js';
import { type Commit, git } from './git.js';
import { CONFIG_TOPIC, configTopic, guideTopics, isTopic, renderGuide, TOPICS } from './guide.js';
import type { OpenGap } from './gaps.js';
import * as history from './history.js';
import type { AgentName } from './init.js';
import { BIN, CONFIG_FILE, ENV_PREFIX } from './names.js';
import { sourcesNaming } from './passages.js';
import { ID_PATTERN, KIND_PATTERN } from './record.js';
import {
  askResult,
  branchResult,
  checkResult,
  ciResult,
  compactResult,
  diffResult,
  findResult,
  type Flat,
  guideResult,
  flatResult,
  gapsResult,
  showResult,
  storyResult,
  summaryResult,
  whoResult,
  whyResult,
} from './results.js';
import { foundDecision, foundTicket } from './search.js';
import { findSecret } from './secrets.js';
import { readSources } from './sources.js';
import { PRIVATE_DIR, readEvents, stateDir, TicketStore } from './state.js';
import { text } from './texts.js';
import { connectSlack, type SlackApi, TOKEN_VARIABLE } from './transports/slack.js';
import { trust as approve, trustStatus } from './trust.js';
import {
  type AgentDecider,
  type AskResult,
  type Config,
  type DecideSource,
  type Decision,
  type FoundSource,
  NotMyCallError,
  PRIORITIES,
  type Priority,
  type Related,
  type Route,
  type Ticket,
} from './types.js';
import { posixPath, visible } from './values.js';

type Refused = Extract<AskResult, { status: 'refused' }>;

class UsageError extends Error {}

const CONTROL = /[\u0000-\u001f\u007f-\u009f]+/g;
const QUESTION_ID = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*$/;
const NUMBER = /^\d+$/;
const FRACTION = /^(\d+(\.\d*)?|\.\d+)$/;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Windows looks for a program in the current folder before PATH, so a repo could bring its own git.exe, unless this is
// set: https://learn.microsoft.com/windows/win32/api/processenv/nf-processenv-needcurrentdirectoryforexepathw
process.env.NoDefaultCurrentDirectoryInExePath = '1';

const cwd = process.cwd();
const agent = process.env[`${ENV_PREFIX}AGENT`] || undefined;
let client: Promise<SlackApi> | undefined;
const slack = () => (client ??= connectSlack(process.env[TOKEN_VARIABLE]));

function printable(said: string): string {
  return said.replace(CONTROL, ' ');
}

function print(lines: string[], stream: NodeJS.WriteStream = process.stdout): void {
  stream.write(`${visible(lines.join('\n'))}\n`);
}

function json(result: Flat): number {
  print([JSON.stringify(result, null, 2)]);
  return result.status === 'refused' ? 1 : 0;
}

function refused({ messages, next, reason }: Refused): number {
  print(reason === 'invalid' ? messages : [...messages, next], process.stderr);
  return 1;
}

function engine(): Engine {
  return new Engine({ cwd, now: () => new Date(), sleep: (ms) => delay(ms), slack });
}

function one(command: string, expected: string, given: string[]): string {
  if (given.length !== 1) throw new UsageError(text('cli.arguments', { bin: BIN, command, expected }));
  return given[0]!;
}

function two(command: string, expected: string, given: string[]): [string, string] {
  if (given.length !== 2) throw new UsageError(text('cli.arguments', { bin: BIN, command, expected }));
  return [given[0]!, given[1]!];
}

function questionId(id: string): string {
  if (!QUESTION_ID.test(id)) throw new UsageError(text('cli.id_invalid', { id }));
  return id;
}

function kindOption(kind: string | undefined): string | undefined {
  if (kind === undefined || KIND_PATTERN.test(kind)) return kind;
  throw new UsageError(`--kind: ${text('config.invalid_kind', { value: JSON.stringify(kind) })}`);
}

function priorityOption(priority: string | undefined): Priority | undefined {
  const known = PRIORITIES.find((name) => name === priority);
  if (priority === undefined || known !== undefined) return known;
  throw new UsageError(`--priority: ${text('config.expected_one_of', { values: PRIORITIES.join(', ') })}`);
}

async function person(as?: string): Promise<string> {
  const config = await loadConfig(cwd);
  if (as === undefined) return whoAmI(config, process.env, await gitConfig(cwd, 'user.email')).key;
  if (Object.hasOwn(config.people, as)) return as;
  if (Object.hasOwn(config.agents ?? {}, as)) throw new UsageError(text('cli.as_agent', { agent: as }));
  throw new NotMyCallError(text('cli.as_unknown', { person: as, people: Object.keys(config.people).join(', ') }));
}

async function agentDecider(key: string): Promise<AgentDecider> {
  const { agents = {} } = await loadConfig(cwd);
  const found = Object.hasOwn(agents, key) ? agents[key] : undefined;
  if (found) return found;
  const known = Object.keys(agents);
  if (known.length === 0) throw new NotMyCallError(text('cli.agent_none', { agent: key, config: CONFIG_FILE }));
  throw new NotMyCallError(text('cli.agent_unknown', { agent: key, agents: known.join(', ') }));
}

async function asked({ decider, because }: Route): Promise<string> {
  if (decider.key === (await viewer())) return text('cli.ask_asked_you', { because });
  return text('cli.ask_asked', { person: decider.key, because });
}

function age(ms: number): string {
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 1) return text('cli.inbox_age_now');
  if (minutes < 60) return text('cli.inbox_age_minutes', { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return text('cli.inbox_age_hours', { n: hours });
  return text('cli.inbox_age_days', { n: Math.floor(hours / 24) });
}

function waiting(ticket: Ticket, now: number): string[] {
  const { id, priority, kind, askedBy = DEFAULTS.askedBy, question, options = [], recommendation } = ticket;
  const elapsed = now - Date.parse(ticket.askedAt);
  const head = [id, priority, ...(kind === undefined ? [] : [kind])];
  head.push(text('cli.inbox_asked', { agent: askedBy, age: age(elapsed) }));
  if (elapsed >= DEFAULTS.sync.staleTicketMs) head.push(text('cli.inbox_stale'));
  const proceeding = priority === 'fyi' || priority === 'can-wait';
  const marker = text(proceeding ? 'cli.inbox_proceeding' : 'cli.inbox_recommended');
  const width = Math.max(...options.map((option) => option.length));
  const lines = options.map((option, index) =>
    index === recommendation ? `  ${index + 1}. ${option.padEnd(width)}   ${marker}` : `  ${index + 1}. ${option}`,
  );
  if (typeof recommendation === 'string') {
    const key = proceeding ? 'cli.inbox_proceeding_text' : 'cli.inbox_recommended_text';
    lines.push(text(key, { answer: recommendation }));
  }
  if (ticket.origin !== undefined) lines.push(text('cli.origin', { origin: ticket.origin }));
  if (ticket.whyUrgent !== undefined) lines.push(text('cli.inbox_urgent', { reason: ticket.whyUrgent }));
  if (ticket.deferred !== undefined) lines.push(text('cli.inbox_deferred', { reason: ticket.deferred.reason }));
  return [head.join('   '), question, ...lines];
}

function standing({ state, decidedBy = '', decidedAt = '' }: Related): string {
  const date = decidedAt.slice(0, 10);
  switch (state) {
    case 'decided':
      return text('cli.found_decided', { person: decidedBy, date });
    case 'assumed':
      return text('cli.found_assumed', { date });
    case 'superseded':
      return text('cli.found_superseded');
    case 'open':
      return text('cli.found_open');
  }
}

function block(found: Related): string[] {
  const head = [found.id, standing(found), ...(found.reviewDue ? [text('cli.found_review_due')] : [])];
  const answer = found.decision === undefined ? [] : [text('cli.found_answer', { decision: found.decision })];
  const note = found.note === undefined ? [] : [text('cli.found_note', { note: found.note })];
  const origin = found.origin === undefined ? [] : [text('cli.origin', { origin: found.origin })];
  const told = [text('cli.found_question', { question: found.question }), ...answer, ...note, ...origin];
  return [printable(head.join('   ')), ...told.map((line) => line.trim().replaceAll('\n', '\n     '))];
}

function sourceBlock({ source, state, file, line, title, heading, date, amendedBy, excerpt }: FoundSource): string[] {
  const standing = state === 'current' ? [] : [text(`cli.source_${state}`)];
  const head = [`${file}:${line}`, text(`cli.source_${source}`), ...standing, ...(date === undefined ? [] : [date])];
  const place = heading === undefined || heading === title ? title : `${title} > ${heading}`;
  const amended = amendedBy === undefined ? [] : [text('cli.source_amended', { by: amendedBy })];
  return [head.join('   '), place, ...amended, excerpt].map(printable);
}

function foundBlocks(decisions: Related[], sources: FoundSource[] = []): string[] {
  return spaced([...decisions.map(block), ...sources.map(sourceBlock)]);
}

/** Joins groups of lines with an empty line between them. */
function spaced(groups: string[][]): string[] {
  return groups.flatMap((lines, index) => (index === 0 ? lines : ['', ...lines]));
}

function columns(rows: string[][]): string[] {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  const pad = (cell: string, column: number) => cell.padEnd(widths[column]!);
  return rows.map((row) => row.map(pad).join('   ').trimEnd());
}

function listLines(decisions: Related[]): string[] {
  const rows = decisions.map(({ id, state, decidedBy = '', decision = '', reviewDue }) => {
    const who = state === 'decided' ? decidedBy : text(`cli.list_${state}`);
    return [id, reviewDue ? `${who}, ${text('cli.found_review_due')}` : who, decision.replace(/\s+/g, ' ').trim()];
  });
  return columns(rows);
}

const indented = (lines: string[]) => lines.map((line) => `  ${line}`);

const today = () => new Date().toISOString().slice(0, 10);

function decisionBlocks(decisions: Decision[], day: string): string[] {
  const groups = decisions.map((decision) => {
    const [head = '', ...rest] = block(foundDecision(decision, day));
    const { status, awaiting } = decision;
    const waits = status === 'assumed' && awaiting !== undefined;
    return [waits ? `${head}   ${text('cli.found_waiting', { person: awaiting })}` : head, ...rest];
  });
  return spaced(groups);
}

function commitLines(commits: Commit[]): string[] {
  const width = Math.max(...commits.map(({ author }) => author.length));
  return commits.map(
    ({ sha, at, author, subject }) => `  ${sha.slice(0, 7)}  ${at.slice(0, 10)}  ${author.padEnd(width)}  ${subject}`,
  );
}

async function records() {
  const config = await loadConfig(cwd);
  const root = await repoRoot(cwd);
  const state = await stateDir(cwd);
  const decisions = new DecisionLog(root, state, config.decisionsDir).list();
  const context: history.GitContext = { git, root, decisionsDir: config.decisionsDir };
  return { config, state, decisions, context };
}

async function init(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      from: { type: 'string' },
      preset: { type: 'string' },
      agent: { type: 'string', multiple: true },
      force: { type: 'boolean' },
      'no-rules': { type: 'boolean' },
      'no-mcp': { type: 'boolean' },
    },
  });
  if (values.from !== undefined && values.from !== 'CODEOWNERS') {
    throw new UsageError(text('cli.init_from_unknown', { value: values.from }));
  }
  const { AGENTS, listPresets, runInit } = await import('./init.js');
  if (values.preset !== undefined) {
    if (values.from !== undefined) throw new UsageError(text('init.preset_and_from'));
    const presets = await listPresets();
    if (!presets.includes(values.preset)) {
      throw new UsageError(text('init.preset_unknown', { presets: presets.join(', '), value: values.preset }));
    }
  }
  const isAgent = (name: string): name is AgentName => Object.hasOwn(AGENTS, name);
  const unknown = values.agent?.find((name) => !isAgent(name));
  if (unknown !== undefined) {
    throw new UsageError(text('cli.init_agent_unknown', { agents: Object.keys(AGENTS).join(', '), value: unknown }));
  }
  const { files, codeowners, sources, found = [], byHand = [] } = await runInit(cwd, {
    from: values.from,
    preset: values.preset,
    agents: values.agent?.filter(isAgent),
    force: values.force,
    rules: !values['no-rules'],
    mcp: !values['no-mcp'],
  });
  const lines = files.map(({ file, action }) => text(`cli.init_${action}`, { file }));
  const [config] = files;
  if (values.preset !== undefined && config?.action === 'kept') {
    lines.push(text('cli.init_preset_kept', { file: config.file, preset: values.preset }));
  }
  if (sources !== undefined && config !== undefined) {
    const globs = [...sources.adrs, ...sources.specs].join(', ');
    lines.push(text('cli.init_sources', { file: config.file, globs }));
  }
  if (codeowners !== undefined && config !== undefined) {
    const { file, guard } = codeowners;
    if (values.from === undefined && values.preset === undefined && config.action === 'created') {
      lines.push(text('cli.init_codeowners', { codeowners: file, file: config.file, bin: BIN }));
    } else if (values.from !== undefined && config.action === 'kept') {
      lines.push(text('cli.init_from_kept', { file: config.file, codeowners: file }));
    }
    if (guard.length > 0) lines.push(text('cli.init_guard', { codeowners: file }), ...guard);
  }
  for (const name of found) {
    const { label, marker } = AGENTS[name];
    lines.push(text('cli.init_agent_found', { marker, agent: label, bin: BIN, name }));
  }
  for (const { agent: name, reason, entry } of byHand) {
    const { label, file } = AGENTS[name];
    const intro = reason === 'not-json' ? 'cli.init_agent_not_json' : 'cli.init_agent_not_edited';
    lines.push(text(intro, { agent: label, file }), '', entry, '');
  }
  print([...lines, text('cli.init_next', { bin: BIN })]);
  return 0;
}

async function doctor(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } } });
  const { runDoctor } = await import('./init.js');
  const result = await runDoctor(cwd, { now: () => new Date(), sleep: (ms) => delay(ms), slack });
  if (values.json) {
    print([JSON.stringify(result, null, 2)]);
  } else {
    const runInit = ` ${text('doctor.run_init', { bin: BIN })}`;
    const missing = result.checks.some((outcome) => !outcome.ok && outcome.fix.includes(runInit));
    print([
      ...result.checks.flatMap(({ check, ...outcome }) =>
        outcome.ok
          ? [text('cli.doctor_passed', { check })]
          : [
              text('cli.doctor_failed', { check }),
              ...outcome.fix.replaceAll(runInit, '').split('\n').map((line) => `      ${line}`),
            ],
      ),
      ...(missing ? [text('cli.doctor_missing', { bin: BIN })] : []),
      ...(result.ok ? [text('cli.doctor_ready')] : []),
      ...(result.suggestions ?? []).flatMap((suggestion) => ['', suggestion]),
    ]);
  }
  return result.ok ? 0 : 1;
}

async function who(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { kind: { type: 'string' }, json: { type: 'boolean' } },
  });
  const result = await engine().who({ kind: kindOption(values.kind), paths: positionals });
  if (values.json) return json(flatResult(result, whoResult));
  if (result.status === 'refused') return refused(result);
  const { decider, because } = result.route;
  print([text('cli.who_route', { person: decider.key, because })]);
  return 0;
}

function decideRequest(ticket: Ticket, sources: DecideSource[], { answerWithinMs }: AgentDecider) {
  const { id, title, question, options, recommendation, context, kind, paths, origin, priority } = ticket;
  const suggested = typeof recommendation === 'number' ? recommendation + 1 : recommendation;
  return {
    v: 1,
    op: 'decide',
    ticket: { id, title, question, options, recommendation: suggested, context, kind, paths, origin, priority },
    route: { decider: ticket.decider, because: ticket.because },
    sources,
    asked_by: ticket.askedBy ?? DEFAULTS.askedBy,
    asked_at: ticket.askedAt,
    answer_by: new Date(Date.parse(ticket.askedAt) + answerWithinMs).toISOString(),
  };
}

function inboxLines(tickets: Ticket[]): string[] {
  const count =
    tickets.length === 1 ? text('cli.inbox_count_one') : text('cli.inbox_count', { n: tickets.length });
  const now = Date.now();
  return [
    tickets.length === 0 ? text('cli.inbox_empty') : count,
    ...tickets.flatMap((ticket) => ['', ...waiting(ticket, now)]),
  ];
}

async function agentInbox(key: string, as: string | undefined, asJson: boolean): Promise<number> {
  if (as !== undefined) throw new UsageError(text('cli.agent_with_as'));
  const decider = await agentDecider(key);
  const result = await engine().check();
  if (result.status === 'refused') return asJson ? json(flatResult(result, checkResult)) : refused(result);
  const forAgent = ({ transport, decider }: Ticket) => transport === AGENT_TRANSPORT && decider === key;
  const tickets = result.status === 'open' ? result.tickets.filter(forAgent) : [];
  if (!asJson) {
    print(inboxLines(tickets));
    return 0;
  }
  const root = await repoRoot(cwd);
  const documents = tickets.length === 0 ? undefined : sourceDocuments(root, await loadConfig(cwd));
  const questions = await Promise.all(
    tickets.map(async (ticket) => decideRequest(ticket, await sourcesForAgent(root, documents, ticket), decider)),
  );
  const next = text('cli.agent_next', { bin: BIN, agent: key });
  print([JSON.stringify({ status: 'open', questions, next }, null, 2)]);
  return 0;
}

function lastReviewFile(state: string, person: string): string {
  return join(state, 'reviews', `${person}.json`);
}

async function lastReview(state: string, person: string): Promise<string | undefined> {
  try {
    const { at } = JSON.parse(await readFile(lastReviewFile(state, person), 'utf8')) as { at?: unknown };
    return typeof at === 'string' ? at : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function answeredByAgent(decision: Decision): decision is Decision & { assumedBy: string } {
  const { assumedBy, decidedBy, status } = decision;
  return assumedBy !== undefined && decidedBy === assumedBy && status !== 'superseded';
}

function reviewLines(answers: Decision[], since: string | undefined): string[] {
  const empty = answers.length === 0;
  const head =
    since === undefined
      ? text(empty ? 'cli.review_empty' : 'cli.review_count', { n: answers.length })
      : text(empty ? 'cli.review_empty_since' : 'cli.review_count_since', { n: answers.length, since });
  const blocks = answers.flatMap((decision) => {
    const { id, assumedBy, decidedAt, status, question, decision: answer, reason, confidence } = decision;
    const state = text(status === 'assumed' ? 'cli.review_waiting' : 'cli.review_decided');
    return [
      '',
      [id, assumedBy, decidedAt.slice(0, 10), state].join('   '),
      text('cli.found_question', { question }),
      text('cli.found_answer', { decision: answer }),
      text('cli.review_reason', { agent: assumedBy!, confidence: confidence ?? '', reason: reason ?? '' }),
    ];
  });
  return [head, ...blocks];
}

async function review(as: string | undefined, asJson: boolean): Promise<number> {
  const me = await person(as);
  const { state, decisions } = await records();
  const since = await lastReview(state, me);
  const answers = decisions
    .filter(answeredByAgent)
    .filter(({ accountable, decidedAt }) => accountable === me && (since === undefined || decidedAt > since))
    .sort((a, b) => b.decidedAt.localeCompare(a.decidedAt));
  await mkdir(join(state, 'reviews'), PRIVATE_DIR);
  await writeFile(lastReviewFile(state, me), `${JSON.stringify({ at: new Date().toISOString() })}\n`);
  if (!asJson) {
    print(reviewLines(answers, since?.slice(0, 16).replace('T', ' ')));
    return 0;
  }
  const listed = answers.map(({ id, assumedBy, question, decision, reason, confidence, model, decidedAt, status }) => ({
    id,
    agent: assumedBy,
    question,
    decision,
    reason,
    confidence,
    model,
    decided_at: decidedAt,
    awaiting_you: status === 'assumed',
  }));
  print([JSON.stringify({ status: 'review', since: since ?? null, answers: listed }, null, 2)]);
  return 0;
}

async function inbox(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      as: { type: 'string' },
      agent: { type: 'string' },
      review: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  });
  if (values.review && values.agent !== undefined) throw new UsageError(text('cli.review_with_agent'));
  if (values.review) return review(values.as, values.json === true);
  if (values.agent !== undefined) return agentInbox(values.agent, values.as, values.json === true);
  const result = await engine().check();
  if (result.status === 'refused') return values.json ? json(flatResult(result, checkResult)) : refused(result);
  const me = await person(values.as);
  const mine = ({ decider }: Ticket) => decider === me;
  const listed = result.status === 'open' ? result.tickets.filter(mine) : [];
  const isFyi = ({ priority }: Ticket) => priority === 'fyi';
  const tickets = [...listed.filter((ticket) => !isFyi(ticket)), ...listed.filter(isFyi)];
  const { next, openFollowUps } = result;
  if (values.json) return json(flatResult({ status: 'open', tickets, next, openFollowUps }, checkResult));
  const hint = tickets.length === 0 ? [] : ['', text('cli.inbox_answer', { bin: BIN })];
  print([...inboxLines(tickets), ...hint]);
  return 0;
}

interface AgentReply {
  confidence?: string;
  reason?: string;
  escalate?: boolean;
  model?: string;
}

async function answerAsAgent(id: string, given: string | undefined, key: string, reply: AgentReply): Promise<number> {
  const decider = await agentDecider(key);
  const written = given?.trim() ?? '';
  const { confidence, reason, escalate, model } = reply;
  const response = {
    ...(NUMBER.test(written) ? { option: Number(written) } : written === '' ? {} : { text: written }),
    confidence: confidence !== undefined && FRACTION.test(confidence) ? Number(confidence) : undefined,
    reason,
    ...(escalate ? { escalate } : {}),
    ...(model === undefined ? {} : { model }),
  };
  const ticket = await new TicketStore(await stateDir(cwd)).get(id);
  if (ticket === undefined) throw new NotMyCallError(text('agent.question_missing', { id, agent: key }));
  const checked = checkAgentAnswer(ticket, response, { by: key, at: new Date().toISOString() });
  if (!checked.ok) throw new NotMyCallError(checked.messages.join('\n'));
  const notmycall = engine();
  await notmycall.answerAsAgent(id, checked.answer);
  const { recorded } = await notmycall.sync();
  const decision = recorded.find((found) => found.id === id);
  if (decision === undefined) {
    print([text('cli.agent_handed', { id, person: decider.owner })]);
  } else {
    const recorded = decision.status === 'assumed' ? 'cli.agent_recorded_assumed' : 'cli.agent_recorded';
    print([text(recorded, { file: decision.file!, person: decider.owner })]);
  }
  return 0;
}

async function answer(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      note: { type: 'string' },
      as: { type: 'string' },
      agent: { type: 'string' },
      confidence: { type: 'string' },
      reason: { type: 'string' },
      escalate: { type: 'boolean' },
      model: { type: 'string' },
    },
  });
  const { agent: key, note: given, as, ...agentReply } = values;
  const expected = '<id> <number or text>';
  if (key !== undefined) {
    if (given !== undefined) throw new UsageError(text('cli.agent_with_note'));
    if (as !== undefined) throw new UsageError(text('cli.agent_with_as'));
    const escalating = agentReply.escalate === true && positionals.length === 1;
    const [id, chosen] = escalating ? [positionals[0]!, undefined] : two('answer', expected, positionals);
    return answerAsAgent(questionId(id), chosen, key, agentReply);
  }
  const agentOnly = Object.entries(agentReply).find(([, value]) => value !== undefined);
  if (agentOnly) throw new UsageError(text('cli.agent_only', { option: `--${agentOnly[0]}` }));
  const [id, chosen] = two('answer', expected, positionals);
  questionId(id);
  const reply = chosen.trim();
  if (reply === '') throw new UsageError(text('error.answer_empty', { id }));
  const note = values.note?.trim() || undefined;
  const option = NUMBER.test(reply) ? Number(reply) - 1 : undefined;
  if (option === undefined && note !== undefined) throw new UsageError(text('cli.note_with_text'));
  const by = await person(values.as);
  const decision = await engine().answer(id, option === undefined ? { text: reply, by } : { option, text: note, by });
  const recorded = by === (await viewer()) ? 'cli.answer_recorded' : 'cli.sync_recorded';
  const lines = [text(recorded, { file: decision.file!, person: by })];
  if (decision.overturned) {
    const { assumed } = decision;
    lines.push(
      assumed === undefined
        ? text('cli.answer_overturned')
        : text('cli.answer_overturned_option', { option: assumed + 1 }),
      text('cli.answer_follow_up', { bin: BIN, id }),
    );
  }
  if (undocumented(await repoRoot(cwd), [decision]).length > 0) {
    const line = printable(documentLine(decision));
    lines.push(text('cli.answer_undocumented', { origin: decision.origin! }), text('cli.undocumented_add', { line }));
  }
  if (findSecret(`${reply} ${note ?? ''}`)) lines.push(text('cli.answer_secret', { file: decision.file! }));
  print(lines);
  return 0;
}

async function ask(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      title: { type: 'string' },
      option: { type: 'string', multiple: true },
      recommend: { type: 'string' },
      context: { type: 'string' },
      kind: { type: 'string' },
      path: { type: 'string', multiple: true },
      origin: { type: 'string' },
      priority: { type: 'string' },
      'why-urgent': { type: 'string' },
      'confirm-new': { type: 'boolean' },
      supersedes: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  const { recommend } = values;
  const result = await engine().ask({
    question: one('ask', '<question>', positionals),
    title: values.title,
    options: values.option,
    recommendation: recommend !== undefined && NUMBER.test(recommend) ? Number(recommend) - 1 : recommend,
    context: values.context,
    kind: kindOption(values.kind),
    paths: values.path,
    origin: values.origin,
    priority: priorityOption(values.priority),
    whyUrgent: values['why-urgent'],
    confirmNew: values['confirm-new'],
    supersedes: values.supersedes,
    askedBy: agent,
  });
  if (values.json) return json(flatResult(result, askResult));
  switch (result.status) {
    case 'review_existing':
      print([...foundBlocks(result.related, result.sources), '', text('cli.ask_review_existing')]);
      return 0;
    case 'assumed': {
      const undelivered = result.next === text('next.assumed') ? [] : [result.next];
      const { id, file } = result.decision;
      const recorded = file === undefined ? text('cli.ask_noted', { id }) : text('cli.ask_assumed', { file });
      print([await asked(result.route), recorded, ...undelivered]);
      return 0;
    }
    case 'pending': {
      const undelivered = result.ticket.ref === undefined ? [result.next] : [];
      print([await asked(result.route), text('cli.ask_pending', { bin: BIN, ticket: result.ticket.id }), ...undelivered]);
      return 0;
    }
    case 'decided': {
      const { decidedBy, decision, file } = result.decision;
      print([text('cli.ask_decided', { person: decidedBy, decision }), text('next.recorded', { file: file! })]);
      return 0;
    }
    case 'refused':
      return refused(result);
  }
}

async function check(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
  if (positionals.length > 1) throw new UsageError(text('cli.arguments', { bin: BIN, command: 'check', expected: '[<id>]' }));
  const id = positionals[0] === undefined ? undefined : questionId(positionals[0]);
  const result = await engine().check({ ticket: id });
  if (values.json) return json(flatResult(result, checkResult));
  switch (result.status) {
    case 'open': {
      const now = Date.now();
      const rows = result.tickets.map(({ id, priority, decider: person, askedAt }) => [
        id,
        priority,
        text('cli.summary_waits', { person, age: age(now - Date.parse(askedAt)) }),
      ]);
      print(rows.length === 0 ? [text('cli.check_none')] : columns(rows));
      return 0;
    }
    case 'pending': {
      const { id, decider, because, deferred } = result.ticket;
      const lines = [text('cli.check_pending', { id, person: decider, because })];
      if (deferred) lines.push(text('cli.check_deferred', { person: deferred.by, reason: deferred.reason }));
      print(lines);
      return 0;
    }
    case 'assumed': {
      const { id, decision, file } = result.decision;
      const recorded = file === undefined ? text('cli.ask_noted', { id }) : text('next.recorded', { file });
      print([text('cli.check_assumed', { decision }), recorded]);
      return 0;
    }
    case 'decided': {
      const { decidedBy, decision, file } = result.decision;
      print([text('cli.ask_decided', { person: decidedBy, decision }), text('next.recorded', { file: file! })]);
      return 0;
    }
    case 'refused':
      if (result.reason === 'invalid') throw new NotMyCallError(text('cli.check_missing', { id: id!, bin: BIN }));
      return refused(result);
  }
}

function synced({ recorded }: SyncResult): string[] {
  return recorded.map(({ status, file, decidedBy }) =>
    status === 'assumed'
      ? text('cli.sync_assumed', { file: file! })
      : text('cli.sync_recorded', { file: file!, person: decidedBy }),
  );
}

function problem(error: unknown): string[] {
  if (error instanceof NotMyCallError) return [error.explained];
  return [error instanceof Error ? error.message : String(error)];
}

async function commitEach(decisions: Decision[]): Promise<void> {
  const root = await repoRoot(cwd);
  const git = (...args: string[]) => promisify(execFile)('git', args, { cwd: root });
  const known = new Map((await records()).decisions.map((decision) => [decision.id, decision.file]));
  for (const { id, file = '', supersedes = '' } of decisions) {
    const files = [file, known.get(supersedes) ?? ''].filter((path) => path !== '' && existsSync(join(root, path)));
    if (!files.includes(file)) continue;
    try {
      await git('add', '--', ...files);
      await git('commit', '--quiet', '--message', text('cli.sync_commit_message', { id }), '--', ...files);
    } catch (error) {
      const reason = (error as { stderr?: string }).stderr?.trim() || (error as Error).message;
      throw new NotMyCallError(text('cli.sync_commit_failed', { file, reason }));
    }
    print([text('cli.sync_committed', { file })]);
  }
}

async function sync(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { watch: { type: 'boolean' }, commit: { type: 'boolean' } } });
  const commit = (result: SyncResult) => (values.commit ? commitEach(result.recorded) : Promise.resolve());
  if (values.watch) {
    print([text('cli.sync_watching')]);
    let committing = Promise.resolve();
    await engine().watch({
      onSync: (result) => {
        const lines = synced(result);
        if (lines.length > 0) print(lines);
        committing = committing.then(() => commit(result)).catch((error) => print(problem(error), process.stderr));
      },
      onError: (error) => print(problem(error), process.stderr),
    });
    return 0;
  }
  const result = await engine().sync();
  const lines = synced(result);
  print(lines.length === 0 ? [text('cli.sync_nothing')] : lines);
  await commit(result);
  return 0;
}

async function timelineIds(filter: history.TimelineFilter): Promise<Set<string> | undefined> {
  if (Object.values(filter).every((value) => value === undefined)) return undefined;
  const { config, decisions } = await records();
  try {
    return new Set(history.timeline(decisions, filter, config, new Date()).map(({ id }) => id));
  } catch (error) {
    if (error instanceof NotMyCallError) throw new UsageError(error.message);
    throw error;
  }
}

function factSentence(told: history.Fact): string | undefined {
  const { fact, by, to, answer, via, priority, reason, timedOut, supersededBy } = told;
  switch (fact) {
    case 'asked': {
      const asked = to === undefined ? 'cli.story_asked' : 'cli.story_asked_to';
      const sentence = text(asked, { by: by ?? DEFAULTS.askedBy, to: to ?? '' });
      return priority === undefined ? sentence : `${sentence} (${priority})`;
    }
    case 'assumed': {
      const assumed = text('cli.story_assumed');
      const sentence = timedOut ? `${assumed} ${text('cli.story_timed_out')}` : assumed;
      return answer === undefined ? sentence : `${sentence}: ${answer}`;
    }
    case 'deferred':
      return text('cli.story_deferred', { person: by ?? '', reason: reason ?? '' });
    case 'decided':
      return text('cli.story_decided', { person: by ?? '', via: via ?? '', answer: answer ?? '' });
    case 'superseded':
      if (supersededBy === undefined) return text('cli.story_superseded');
      return text('cli.story_superseded_by', { id: supersededBy });
    case 'delivered':
      return undefined;
    default:
      return text(`cli.story_${fact}`);
  }
}

function when(at: string | undefined): string {
  if (at === undefined) return ''.padEnd(16);
  return Number.isNaN(Date.parse(at)) ? at : new Date(at).toISOString().slice(0, 16).replace('T', ' ');
}

async function story(id: string) {
  const { decisions, state, context } = await records();
  const sources = { decisions, tickets: await new TicketStore(state).list(), events: await readEvents(state) };
  const told = history.historyOf(id, sources);
  if (told === undefined) return undefined;
  const chain = await history.chainCommits(history.supersedeChain(id, decisions), context);
  return { told, chain, commits: told.decision && (await history.commitsOf(told.decision, context)) };
}

function storyLines(
  { id, decision, ticket, facts, found }: history.DecisionStory,
  commits: history.DecisionCommits | undefined,
  chain: history.ChainLink[],
  day: string,
): string[] {
  const head =
    decision === undefined
      ? block({ id, state: 'open', question: ticket!.question, score: 0 })
      : decisionBlocks([decision], day);
  const told = facts.flatMap((fact) => {
    const sentence = factSentence(fact);
    return sentence === undefined ? [] : [`  ${when(fact.at)}  ${sentence}`];
  });
  const lines = [...head, '', ...told];
  if (commits?.wrote.length) lines.push('', text('cli.story_commits_wrote'), ...commitLines(commits.wrote));
  if (commits?.builtOn.length) lines.push('', text('cli.story_commits_built'), ...commitLines(commits.builtOn));
  if (decision && commits === undefined) lines.push('', text('cli.why_no_git'));
  lines.push(...chainLines(chain, id, day));
  if (found > 0) lines.push('', text('cli.story_found', { n: found }));
  return lines;
}

function branchLines(base: string, { added, changed, archives }: history.BranchChanges, day: string): string[] {
  const sections = [
    ...(added.length === 0 ? [] : [[text('cli.log_base_added', { base }), '', ...decisionBlocks(added, day)]]),
    ...(changed.length === 0 ? [] : [[text('cli.log_base_changed', { base }), '', ...decisionBlocks(changed, day)]]),
    ...(archives.length === 0 ? [] : [[text('cli.log_base_archived', { base, files: archives.join(', ') })]]),
  ];
  if (sections.length === 0) return [text('cli.log_base_none', { base })];
  return spaced(sections);
}

async function branch(base: string, asJson: boolean | undefined): Promise<number> {
  const { decisions, context } = await records();
  const changes = await history.branchChanges(base, decisions, context);
  const day = today();
  if (asJson) return json(branchResult(base, changes, day));
  print(branchLines(base, changes, day));
  return 0;
}

function summaryLines(found: history.DecisionSummary, now: number): string[] {
  const rows = [
    [text('cli.summary_people'), String(found.decidedByPeople)],
    [text('cli.summary_agents'), String(found.decidedByAgents)],
    [text('cli.summary_answered'), String(found.assumptionsAnswered)],
    [text('cli.summary_overturned'), String(found.overturned)],
    [text('cli.summary_waiting'), String(found.waiting)],
  ];
  const lines = columns(rows);
  if (found.waiting === 0) return lines;
  const oldest = found.oldestWaiting.map(({ id, priority, awaiting, askedAt }) => {
    const waits = text('cli.summary_waits', { person: awaiting, age: age(now - Date.parse(askedAt)) });
    return `  ${[id, ...(priority === undefined ? [] : [priority]), waits].join('   ')}`;
  });
  const perPerson = indented(columns(found.waitingBy.map(({ person, count }) => [person, String(count)])));
  return [...lines, '', text('cli.summary_oldest'), ...oldest, '', text('cli.summary_by_person'), ...perPerson];
}

async function summarize(asJson: boolean | undefined): Promise<number> {
  const { decisions, state } = await records();
  const found = history.summary(decisions, await new TicketStore(state).list());
  if (asJson) return json(summaryResult(found));
  print(summaryLines(found, Date.now()));
  return 0;
}

async function log(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      since: { type: 'string' },
      until: { type: 'string' },
      by: { type: 'string' },
      area: { type: 'string' },
      status: { type: 'string' },
      base: { type: 'string' },
      summary: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  });
  const { since, until, by, area, status, base, summary } = values;
  if (base !== undefined || summary) {
    const others = [...positionals, since, until, by, area, status, summary ? base : undefined];
    if (others.some((value) => value !== undefined)) {
      throw new UsageError(text('cli.log_alone', { option: summary ? '--summary' : '--base <ref>' }));
    }
    return summary ? summarize(values.json) : branch(base!, values.json);
  }
  const kept = await timelineIds({ since, until, by, area, status });
  const told = kept === undefined && positionals.length === 1 ? await story(positionals[0]!) : undefined;
  if (told !== undefined) {
    if (values.json) return json(storyResult(told.told, told.commits, told.chain));
    print(storyLines(told.told, told.commits, told.chain, today()));
    return 0;
  }
  const query = positionals.join(' ').trim();
  const request = { topic: query, among: kept, askedBy: agent };
  let result = query === '' ? await engine().list() : await engine().find(request);
  if (kept !== undefined && result.status !== 'refused') {
    const decisions = result.decisions.filter(({ id }) => kept.has(id));
    const found = decisions.length > 0 ? 'found' : 'none';
    result = { ...result, status: found, decisions, next: text(`next.${found}`) };
  }
  if (values.json) return json(flatResult(result, findResult));
  if (result.status === 'refused') return refused(result);
  const { decisions, sources = [] } = result;
  if (decisions.length + sources.length > 0) print(query === '' ? listLines(decisions) : foundBlocks(decisions, sources));
  else if (query !== '') print([text('cli.log_none', { query })]);
  else print([kept === undefined ? text('cli.log_empty') : text('cli.log_none_filtered')]);
  return 0;
}

function explained(found: history.PathHistory, day: string): string[] {
  const path = found.path || '.';
  const lines =
    found.decisions.length === 0
      ? [text('cli.why_none', { path })]
      : [text('cli.why_decisions', { path }), '', ...decisionBlocks(found.decisions, day)];
  if (found.questions?.length) lines.push('', text('cli.why_questions', { path }), '', ...foundBlocks(found.questions));
  if (found.sources?.length) lines.push('', text('cli.why_sources', { path }), '', ...foundBlocks([], found.sources));
  if (!found.git) return [...lines, '', text('cli.why_no_git')];
  if (found.commits.length === 0) return [...lines, '', text('cli.why_no_commits', { path })];
  const commits = commitLines(found.commits).map((line, index) => {
    const ids = found.commits[index]!.decisions;
    return ids.length === 0 ? line : `${line}   (${ids.join(', ')})`;
  });
  const behind = [...lines, '', text('cli.why_commits', { path }), ...commits];
  if (found.committed.length === 0) return behind;
  return [...behind, '', text('cli.why_committed'), '', ...decisionBlocks(found.committed, day)];
}

function insideRepo(path: string): string {
  const normal = posix.normalize(posixPath(path));
  const outside = posix.isAbsolute(normal) || win32.isAbsolute(path) || normal === '..' || normal.startsWith('../');
  if (outside) throw new UsageError(text('cli.why_outside', { path }));
  return path;
}

async function why(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
  if (positionals.length === 0) throw new UsageError(text('cli.arguments', { bin: BIN, command: 'why', expected: '<path>...' }));
  const paths = positionals.map(insideRepo);
  const { config, state, decisions, context } = await records();
  const recorded = new Set(decisions.map(({ id }) => id));
  const open = (await new TicketStore(state).list()).filter(({ id }) => !recorded.has(id));
  const found: history.PathHistory[] = [];
  const documents = sourceDocuments(context.root, config);
  for (const path of paths) {
    const behind = await history.why(path, decisions, config.areas, context);
    behind.questions = open.filter((ticket) => history.completes(ticket, path)).map(foundTicket);
    if (documents) behind.sources = await dated(context.root, sourcesNaming(documents, path, DEFAULTS.sources.namingLimit));
    found.push(behind);
  }
  const day = today();
  if (values.json) return json(whyResult(found, day));
  print(spaced(found.map((path) => explained(path, day))));
  return 0;
}

function gapBlock({ file, line, heading, marker, text: words, decider, because, state, related }: OpenGap): string[] {
  const head = [`${file}:${line}`, text(`cli.gap_${marker}`), text(`cli.gap_${state}`)];
  const about = related.map(({ id, decision }) => (decision === undefined ? id : `${id}: ${decision}`));
  const lines = [
    head.join('   '),
    heading === undefined || heading === words ? words : `${heading} > ${words}`,
    ...about,
    ...(state === 'open' ? [text('cli.who_route', { person: decider, because })] : []),
  ];
  return lines.map(printable);
}

async function gaps(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
  const result = await engine().gaps({ paths: positionals.map(insideRepo) });
  if (values.json) return json(flatResult(result, gapsResult));
  if (result.status === 'refused') return refused(result);
  const { sources } = await loadConfig(cwd);
  const incomplete = undocumentedLines(result.undocumented);
  const listed = result.gaps.map(gapBlock);
  const none = sources ? text('cli.gaps_none') : text('cli.gaps_no_sources', { file: CONFIG_FILE, bin: BIN });
  print(spaced([...(listed.length > 0 ? listed : [[none]]), ...(incomplete.length > 0 ? [incomplete] : [])]));
  return 0;
}

async function adr(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { write: { type: 'boolean' } } });
  const id = questionId(one('adr', '<id>', positionals));
  const { config, decisions, context } = await records();
  const decision = decisions.find((found) => found.id === id);
  if (decision === undefined) throw new NotMyCallError(text('cli.show_missing', { id, bin: BIN }));
  const draft = draftAdr(context.root, config, decision);
  if (values.write) {
    writeDraft(context.root, draft);
    print([text('cli.adr_written', { file: draft.file })]);
    return 0;
  }
  print([draft.markdown.trimEnd()]);
  print(['', text('cli.adr_draft', { file: draft.file })], process.stderr);
  return 0;
}

type AgentAnswerState = 'awaiting' | 'confirmed' | 'overturned' | 'decided';

function agentAnswers({ waiting, unverified, verifiable }: BranchCheck): Decision[] {
  return [...waiting, ...unverified, ...verifiable].filter(({ assumedBy }) => assumedBy !== undefined);
}

function agentAnswerState({ status, decidedBy, assumedBy, overturned }: Decision): AgentAnswerState {
  if (status === 'assumed') return 'awaiting';
  if (decidedBy === assumedBy) return 'decided';
  return overturned ? 'overturned' : 'confirmed';
}

function agentAnswerBlocks(decisions: Decision[], day: string): string[] {
  const groups = decisions.map((decision) => {
    const [head = '', ...rest] = block(foundDecision(decision, day));
    const { assumedBy: agent, accountable: person = '' } = decision;
    const state = text(`cli.ci_agent_${agentAnswerState(decision)}`, { agent: agent!, person });
    return [`${head}   ${state}`, ...rest];
  });
  return spaced(groups);
}

function undocumentedLines(decisions: Decision[]): string[] {
  if (decisions.length === 0) return [];
  const blocks = decisions.map((decision) => [
    printable(`${decision.origin}   ${decision.id}`),
    text('cli.undocumented_add', { line: printable(documentLine(decision)) }),
  ]);
  return [text('cli.undocumented'), '', ...spaced(blocks)];
}

function ciLines(check: BranchCheck, undecided: UndecidedArea[], day: string): string[] {
  const { base, waiting, followUps, unverified, verifiable, configFiles, archives } = check;
  const incomplete = undocumentedLines(check.undocumented);
  const byAgents = agentAnswers(check);
  const others = (decisions: Decision[]) => decisions.filter((decision) => !byAgents.includes(decision));
  const closed = (decisions: Decision[]) => others(decisions).filter((decision) => !followUps.includes(decision));
  const groups: [string, Decision[]][] = [
    [text('cli.ci_waiting'), others(waiting)],
    [text('cli.ci_follow_ups'), followUps],
    [text('cli.ci_unverified'), closed(unverified)],
    [text('cli.ci_slack'), closed(verifiable)],
  ];
  const sections = groups.flatMap(([title, decisions]) =>
    decisions.length === 0 ? [] : [[title, '', ...decisionBlocks(decisions, day)]],
  );
  if (byAgents.length > 0) sections.push([text('cli.ci_agents'), '', ...agentAnswerBlocks(byAgents, day)]);
  if (incomplete.length > 0) sections.push(incomplete);
  const areas = undecided.map(({ area, owner, files }) => [
    text('cli.ci_undecided_area', { area, owner }),
    ...indented(files.map(printable)),
  ]);
  const notes = [
    ...(configFiles.length === 0 ? [] : [text('cli.ci_config', { files: printable(configFiles.join(', ')) })]),
    ...(archives.length === 0 ? [] : [text('cli.log_base_archived', { base, files: archives.join(', ') })]),
  ];
  const head = [text(sections.length === 0 ? 'cli.log_base_none' : 'cli.ci_base', { base })];
  if (areas.length > 0) sections.push([text('cli.ci_undecided')], ...areas);
  return spaced([head, ...sections, ...(notes.length === 0 ? [] : [notes])]);
}

function proofLines(proofs: SlackProof[] | undefined): string[] {
  if (proofs === undefined) return [];
  if (proofs.length === 0) return [text('cli.ci_verify_none')];
  return proofs.filter(({ problem }) => problem === undefined).map(({ id }) => text('cli.ci_verified', { id }));
}

async function ci(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      strict: { type: 'boolean' },
      verify: { type: 'boolean' },
      'require-decisions': { type: 'boolean' },
      base: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  const { config, decisions, context } = await records();
  const base = values.base ?? (await defaultBase(context, process.env.GITHUB_BASE_REF || undefined));
  const checked = await checkBranch(base, decisions, context);
  const { verifiable } = checked;
  let proofs: SlackProof[] | undefined;
  if (values.verify) proofs = verifiable.length === 0 ? [] : await verifySlack(verifiable, config, await slack());
  const unproven = (proofs ?? []).filter(({ problem }) => problem !== undefined);
  const required = requiredAreas(config, values['require-decisions'] === true);
  const undecided = undecidedAreas(checked, config.areas, required, config.decisionsDir);
  const failsStrictly = values.strict === true && failsStrict(checked);
  const failsDocuments = config.ci?.requireDocumented === true && checked.undocumented.length > 0;
  const failed = failsStrictly || unproven.length > 0 || undecided.length > 0 || failsDocuments;
  const day = today();
  if (values.json) {
    const result = ciResult({ check: checked, proofs, required, undecided, failed }, day);
    const answers = agentAnswers(checked).map((decision) => ({
      id: decision.id,
      agent: decision.assumedBy,
      accountable: decision.accountable ?? null,
      state: agentAnswerState(decision),
    }));
    print([JSON.stringify(config.agents ? { ...result, agent_answers: answers } : result, null, 2)]);
    return failed ? 1 : 0;
  }
  const verified = proofLines(proofs);
  print([...ciLines(checked, undecided, day), ...(verified.length === 0 ? [] : ['', ...verified])]);
  const problems = unproven.map(({ id, file = id, problem }) => text('cli.ci_unproven', { file, problem: problem! }));
  if (failsStrictly) problems.push(text('cli.ci_strict_failed', { bin: BIN }));
  if (undecided.length > 0) problems.push(text('cli.ci_undecided_failed', { bin: BIN }));
  if (failsDocuments) problems.push(text('cli.ci_undocumented_failed', { bin: BIN }));
  if (problems.length > 0) print(problems, process.stderr);
  return failed ? 1 : 0;
}

async function compact(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } } });
  const config = await loadConfig(cwd);
  const log = new DecisionLog(await repoRoot(cwd), await stateDir(cwd), config.decisionsDir);
  const moved = log.compact(new Date());
  if (values.json) return json(compactResult(moved, today()));
  if (moved.length === 0) {
    print([text('cli.compact_none', { days: DEFAULTS.compact.fyiAgeMs / DAY })]);
    return 0;
  }
  const lines = moved.map(({ id, file }) => text('cli.compact_moved', { id, file: file! }));
  print([...lines, '', text('cli.compact_commit')]);
  return 0;
}

async function markdownUnder(root: string, dir: string): Promise<string[]> {
  const entries = await readdir(join(root, dir), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const found: string[] = [];
  for (const entry of entries.filter(({ name }) => !name.startsWith('.'))) {
    const path = posix.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await markdownUnder(root, path)));
    else if (entry.name.endsWith('.md')) found.push(path);
  }
  return found.sort();
}

async function decisionProblems(
  root: string,
  dir: string,
  documents: ReadonlySet<string>,
): Promise<{ files: number; problems: string[] }> {
  const { checkDecisionFile } = await import('./schema.js');
  const problems: string[] = [];
  const owners = new Map<string, string>();
  let files = 0;
  for (const file of (await markdownUnder(root, dir)).filter((name) => !documents.has(name))) {
    const checked = checkDecisionFile(await readFile(join(root, file), 'utf8'));
    if (checked === undefined) continue;
    files++;
    problems.push(...checked.problems.map((found) => `${file}: ${found}`));
    const ids = checked.archived ?? [posix.basename(file, '.md')];
    for (const id of ids) {
      const owner = owners.get(id);
      if (owner === undefined) owners.set(id, file);
      else problems.push(`${file}: ${text('validate.repeated_id', { id, file: owner })}`);
    }
  }
  return { files, problems };
}

function rangeLabel(spec: string, range: history.RefRange): string {
  return range.to === undefined ? text('cli.diff_working_tree', { ref: spec }) : spec;
}

function replacedBlocks(decisions: Decision[], day: string): string[] {
  const groups = decisions.map((decision) => {
    const [head = '', ...rest] = decisionBlocks([decision], day);
    const by = decision.supersededBy;
    return [by === undefined ? head : `${head}   ${text('cli.diff_replaced_by', { id: by })}`, ...rest];
  });
  return spaced(groups);
}

function diffLines(range: string, { changes, moved }: history.DecisionDiff, day: string, waiting = false): string[] {
  const sections = history.DECISION_CHANGES.map((change) => ({
    change,
    decisions: changes.filter((entry) => entry.change === change).map(({ decision }) => decision),
  })).filter(({ decisions }) => decisions.length > 0);
  const stat = sections.map(({ change, decisions }) => `${decisions.length} ${change}`).join(', ');
  const none = text(waiting ? 'cli.diff_none_waiting' : 'cli.diff_none', { range });
  const lines = [sections.length === 0 ? none : text('cli.diff_stat', { range, stat })];
  for (const { change, decisions } of sections) {
    lines.push('', text(`cli.diff_${change}`), '', ...replacedBlocks(decisions, day));
  }
  if (moved.length > 0) lines.push('', text('cli.diff_moved', { n: moved.length }));
  return lines;
}

const waitsOnSomeone = ({ change, decision }: history.ChangedDecision) =>
  change !== 'removed' && decision.status === 'assumed' && decision.awaiting !== undefined;

async function diff(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { waiting: { type: 'boolean' }, json: { type: 'boolean' } },
  });
  const spec = one('diff', '<ref> or <from>..<to>', positionals);
  const range = history.parseRange(spec);
  const { context } = await records();
  const all = await history.decisionsBetween(range, context);
  const found = values.waiting ? { ...all, changes: all.changes.filter(waitsOnSomeone), moved: [] } : all;
  const day = today();
  if (values.json) return json(diffResult(range, found, day));
  print(diffLines(rangeLabel(spec, range), found, day, values.waiting));
  return 0;
}

type Shown = Omit<history.DecisionAt, 'commit'> & { commit?: Commit };

function chainLines(links: history.ChainLink[], shown: string, day: string): string[] {
  if (links.length < 2) return [];
  const standings = links.map(({ decision }) => standing(foundDecision(decision, day)));
  const ids = Math.max(...links.map(({ decision }) => decision.id.length));
  const width = Math.max(...standings.map((words) => words.length));
  const lines = links.map(({ decision, recordedIn: commit }, index) => {
    const recorded = commit ? `${commit.sha.slice(0, 7)}  ${commit.at.slice(0, 10)}` : text('cli.chain_uncommitted');
    const line = `  ${decision.id.padEnd(ids)}   ${standings[index]!.padEnd(width)}   ${recorded}`;
    return decision.id === shown ? `${line}   ${text('cli.chain_this')}` : line;
  });
  return ['', text('cli.chain'), ...lines];
}

async function current(id: string, decisions: Decision[], context: history.GitContext): Promise<Shown | undefined> {
  const decision = decisions.find((candidate) => candidate.id === id);
  if (decision?.file === undefined) return undefined;
  if (history.isArchive(decision.file, context.decisionsDir)) return { decision };
  const markdown = await readFile(join(context.root, ...decision.file.split('/')), 'utf8').catch(() => undefined);
  return markdown === undefined ? { decision } : { decision, markdown };
}

async function show(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
  const target = one('show', '<id>[@<ref>]', positionals);
  const at = target.indexOf('@');
  const id = at === -1 ? target : target.slice(0, at);
  const ref = at === -1 ? undefined : target.slice(at + 1);
  if (!ID_PATTERN.test(id)) throw new UsageError(text('cli.id_invalid', { id }));
  if (ref === '') throw new UsageError(text('cli.arguments', { bin: BIN, command: 'show', expected: '<id>[@<ref>]' }));
  const { decisions, context } = await records();
  const found: Shown | undefined =
    ref === undefined ? await current(id, decisions, context) : await history.decisionAt(id, ref, context);
  if (found === undefined) {
    if (ref === undefined) throw new NotMyCallError(text('cli.show_missing', { id, bin: BIN }));
    throw new NotMyCallError(text('cli.show_missing_at', { id, ref }));
  }
  const chain = await history.chainCommits(history.supersedeChain(id, decisions), context);
  const day = today();
  if (values.json) return json(showResult(found, ref, chain));
  const { decision, commit, markdown = renderDecision(decision) } = found;
  const file = decision.file ?? '';
  const head = commit
    ? text('cli.show_at', { file, ref: ref!, sha: commit.sha.slice(0, 7), date: commit.at.slice(0, 10) })
    : text('cli.show_file', { file });
  print([head, '', markdown.replace(/\r?\n$/, ''), ...chainLines(chain, id, day)]);
  return 0;
}

async function validate(args: string[]): Promise<number> {
  parseArgs({ args, options: {} });
  let config: Config;
  try {
    config = await loadConfig(cwd);
  } catch (error) {
    if (!(error instanceof NotMyCallError)) throw error;
    print([error.explained]);
    return 1;
  }
  const file = await findConfigFile(cwd);
  const lines = [
    file === undefined
      ? text('cli.validate_solo', { file: CONFIG_FILE, person: config.default })
      : text('cli.validate_valid', { file: relative(cwd, file) }),
    ...configWarnings(config),
  ];
  const dir = config.decisionsDir;
  const root = await repoRoot(cwd);
  const sources = config.sources && readSources(root, config.sources);
  const documents = new Set(sources?.documents.map(({ file: name }) => name));
  const { files, problems } = await decisionProblems(root, dir, documents);
  const unread = (sources?.problems ?? []).map(({ file, problem }) => printable(`${file}: ${problem}`));
  if (problems.length > 0) problems.push(text('cli.validate_decisions_invalid', { bin: BIN }));
  if (unread.length > 0) unread.push(text('cli.validate_sources_invalid', { file: config.source!, bin: BIN }));
  if (problems.length + unread.length > 0) {
    print([...lines, ...problems, ...unread]);
    return 1;
  }
  if (files === 1) lines.push(text('cli.validate_decisions_one', { dir }));
  if (files > 1) lines.push(text('cli.validate_decisions', { n: files, dir }));
  if (sources !== undefined) {
    const adrs = sources.documents.filter(({ source }) => source === 'adr').length;
    const specs = sources.documents.length - adrs;
    const read = text('cli.validate_sources', { adrs, specs });
    lines.push(adrs + specs === 0 ? text('cli.validate_sources_none', { file: config.source! }) : read);
  }
  print(lines);
  return 0;
}

async function confirmed(question: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  const reply = await new Promise<string>((resolve) => {
    terminal.once('close', () => resolve(''));
    terminal.question(question, resolve);
  });
  terminal.close();
  return /^y(es)?$/i.test(reply.trim());
}

async function trust(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { list: { type: 'boolean' } } });
  if (!values.list && process.env[DEPTH_VARIABLE]) throw new NotMyCallError(text('cli.trust_depth', { bin: BIN }));
  const root = await repoRoot(cwd);
  const entries = await trustStatus(await loadConfig(cwd), root);
  if (entries.length === 0) {
    print([text('cli.trust_nothing', { file: CONFIG_FILE })]);
    return 0;
  }
  const files = [...new Set(entries.flatMap((entry) => entry.files))];
  print([
    ...indented(columns(entries.map(({ name, run, state }) => [name, commandLine(run), text(`cli.trust_${state}`)]))),
    ...(files.length === 0 ? [] : [text('cli.trust_files', { files: commandLine(files) })]),
  ]);
  if (values.list) {
    if (entries.some(({ state }) => state !== 'trusted')) print([text('cli.trust_pending', { bin: BIN })]);
    return 0;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new NotMyCallError(text('cli.trust_terminal', { bin: BIN }));
  if (!(await confirmed(text('cli.trust_question')))) throw new NotMyCallError(text('cli.trust_declined'));
  await approve(entries, root);
  print([text('cli.trust_done', { bin: BIN })]);
  return 0;
}

async function resolve(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { document: { type: 'boolean' } },
  });
  const id = questionId(one('resolve', '<id>', positionals));
  if (values.document) {
    const { file, origin } = await engine().closeDocument(id);
    print([text('cli.resolve_document', { file: file!, origin: origin! })]);
    return 0;
  }
  const decision = await engine().resolve(id);
  print([text('cli.resolve_done', { file: decision.file! })]);
  return 0;
}

async function defer(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { as: { type: 'string' } } });
  const [id, reason] = two('defer', '<id> <reason>', positionals);
  await engine().defer(questionId(id), { by: await person(values.as), reason });
  print([text('cli.defer_done', { id })]);
  return 0;
}

async function cancel(args: string[]): Promise<number> {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const { id } = await engine().cancel(questionId(one('cancel', '<id>', positionals)));
  print([text('cli.cancel_done', { id })]);
  return 0;
}

async function guide(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
  if (positionals.length > 1) throw new UsageError(text('cli.arguments', { bin: BIN, command: 'guide', expected: '[<topic>]' }));
  const [topic] = positionals;
  if (topic === CONFIG_TOPIC) {
    const config = await configTopic(cwd);
    if (values.json) return json(guideResult([config]));
    print([config.text]);
    return 0;
  }
  if (topic !== undefined && !isTopic(topic)) {
    throw new UsageError(text('cli.guide_unknown', { topic, topics: [...TOPICS, CONFIG_TOPIC].join(', ') }));
  }
  const topics = guideTopics(topic);
  if (values.json) return json(guideResult(topics));
  print([renderGuide(topics)]);
  return 0;
}

async function mcp(args: string[]): Promise<number> {
  const { serve } = await import('./mcp.js');
  serve(args);
  return 0;
}

async function viewer(as?: string): Promise<string | undefined> {
  if (as !== undefined) return person(as);
  return person().catch((error: unknown) => {
    if (error instanceof NotMyCallError) return undefined;
    throw error;
  });
}

function portOption(port: string | undefined): number {
  if (port === undefined) return 0;
  if (NUMBER.test(port) && Number(port) <= 65535) return Number(port);
  throw new UsageError(text('cli.ui_port', { port }));
}

async function snapshot(folder: string): Promise<number> {
  const [{ readOverview }, { readAssets }, { writeSnapshot }] = await Promise.all([
    import('./ui/actions.js'),
    import('./ui/page.js'),
    import('./ui/snapshot.js'),
  ]);
  const overview = await readOverview(engine(), cwd, undefined, new Date());
  const file = await writeSnapshot(folder, overview, await readAssets());
  print([text('cli.ui_static_done', { file })]);
  return 0;
}

async function ui(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      port: { type: 'string' },
      as: { type: 'string' },
      open: { type: 'boolean' },
      static: { type: 'string' },
    },
  });
  if (values.static !== undefined) {
    const serving = values.port !== undefined || values.as !== undefined || values.open;
    if (serving) throw new UsageError(text('cli.ui_static_alone'));
    return snapshot(values.static);
  }
  const port = portOption(values.port);
  const me = await viewer(values.as);
  const [{ readOverview, runAction }, { readAssets }, { serveUi }, { openBrowser }] = await Promise.all([
    import('./ui/actions.js'),
    import('./ui/page.js'),
    import('./ui/server.js'),
    import('./ui/browser.js'),
  ]);
  const server = await serveUi({
    port,
    assets: await readAssets(),
    overview: () => readOverview(engine(), cwd, me, new Date()),
    act: (action) => runAction(action, { engine: engine(), cwd, me }),
  });
  const acting =
    me === undefined ? text('cli.ui_read_only', { variable: `${ENV_PREFIX}USER` }) : text('cli.ui_acting', { person: me });
  print([text('cli.ui_serving', { url: server.url }), acting]);
  if (values.open) openBrowser(server.url);
  await new Promise<void>((resolve) => {
    const stop = () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      resolve();
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
  await server.close();
  return 0;
}

const COMMANDS = {
  adr,
  answer,
  ask,
  cancel,
  check,
  ci,
  compact,
  defer,
  diff,
  doctor,
  gaps,
  guide,
  inbox,
  init,
  log,
  mcp,
  resolve,
  show,
  sync,
  trust,
  ui,
  validate,
  who,
  why,
} satisfies Record<string, (args: string[]) => Promise<number>>;

const isCommand = (name: string | undefined): name is keyof typeof COMMANDS =>
  name !== undefined && Object.hasOwn(COMMANDS, name);

function help(name: string | undefined): string {
  return text(isCommand(name) ? `usage.${name}` : 'cli.usage', { bin: BIN, config: CONFIG_FILE });
}

async function notACommand(name: string): Promise<string | undefined> {
  if (await stat(resolvePath(cwd, name)).then(() => true, () => false)) return undefined;
  const suggestion = closest(name, Object.keys(COMMANDS));
  if (suggestion !== undefined) return text('cli.command_unknown', { name, suggestion });
  return /^-|[\\/.*?[\]{}()!]/.test(name) ? undefined : text('cli.command_none', { name, bin: BIN });
}

async function main(argv: string[]): Promise<number> {
  const end = argv.indexOf('--');
  const options = end === -1 ? argv : argv.slice(0, end);
  const [name, ...rest] = argv;
  if (name === undefined) {
    print([help(name)], process.stderr);
    return 2;
  }
  if (name === 'help' || options.includes('--help') || options.includes('-h')) {
    print([help(name === 'help' ? rest[0] : name)]);
    return 0;
  }
  if (isCommand(name)) return COMMANDS[name](rest);
  const refusal = await notACommand(name);
  if (refusal !== undefined) throw new UsageError(refusal);
  return who(argv);
}

/** Node adds advice about positional arguments that fits no command here. */
function withoutAdvice({ message }: Error): string {
  return message.replace(/(?<=^Unknown option '[^']*')\. .*$/s, '.');
}

function failure(error: unknown): number {
  const code = String((error as NodeJS.ErrnoException | undefined)?.code);
  if (error instanceof UsageError || code.startsWith('ERR_PARSE_ARGS_')) {
    const [name] = process.argv.slice(2);
    const command = isCommand(name) ? `${BIN} ${name}` : BIN;
    print([withoutAdvice(error as Error), text('cli.help', { command })], process.stderr);
    return 2;
  }
  if (error instanceof NotMyCallError) {
    print([error.explained], process.stderr);
    return 1;
  }
  throw error;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.exitCode = failure(error);
}
