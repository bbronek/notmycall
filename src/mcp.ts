import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { CLIENT_INFO_META_KEY, McpServer } from '@modelcontextprotocol/server';
import type { CallToolResult, ServerContext } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';
import { AgentInbox } from './agents/inbox.js';
import { loadConfig, repoRoot } from './config.js';
import { sourceDocuments, sourcesForAgent } from './consult.js';
import { DEFAULTS } from './defaults.js';
import { Engine, type EngineOptions, type WithFollowUps } from './engine.js';
import { configExplained, guideTopics, renderGuide } from './guide.js';
import { CONFIG_FILE, ENV_PREFIX, PACKAGE } from './names.js';
import { type Prompt, PROMPTS } from './prompts.js';
import { KIND_PATTERN } from './record.js';
import {
  answerResult,
  type AnswerOutcome,
  askResult,
  checkResult,
  findResult,
  type Flat,
  flatResult,
  gapsResult,
  questionsResult,
  recordResult,
  whoResult,
} from './results.js';
import { kindsOf } from './routing.js';
import { stateDir, TicketStore } from './state.js';
import { text } from './texts.js';
import { connectSlack, type SlackApi, TOKEN_VARIABLE } from './transports/slack.js';
import { type AgentAnswer, type AgentDecider, type Config, NotMyCallError, PRIORITIES } from './types.js';
import { isoTime } from './values.js';

export interface ServerOptions extends EngineOptions {
  agent?: string;
}

export const { version } = z
  .object({ version: z.string() })
  .parse(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')));

const kind = z.string().regex(KIND_PATTERN).optional();
const paths = z.array(z.string()).optional();
const origin = z.string().optional();

export const findInput = z.object({ topic: z.string(), kind, paths, limit: z.number().int().min(1).optional() });

export const gapsInput = z.object({ paths, limit: z.number().int().min(1).optional() });

export const whoInput = z.object({ kind, paths });

export const askInput = z.object({
  question: z.string(),
  title: z.string().optional(),
  options: z.array(z.string()).optional(),
  recommendation: z.union([z.number().int(), z.string()]).optional(),
  context: z.string().optional(),
  kind,
  paths,
  origin,
  priority: z.enum(PRIORITIES).optional(),
  why_urgent: z.string().optional(),
  confirm_new: z.boolean().optional(),
  supersedes: z.string().optional(),
});

export const checkInput = z.object({
  ticket: z.string().optional(),
  wait_seconds: z.number().min(0).optional(),
  resolve: z.boolean().optional(),
});

export const recordInput = z.object({
  question: z.string(),
  decision: z.string(),
  said_by: z.string().optional(),
  title: z.string().optional(),
  kind,
  paths,
  origin,
  context: z.string().optional(),
  confirm_new: z.boolean().optional(),
});

const listQuestionsInput = z.object({ limit: z.number().int().min(1).optional() });

const answerQuestionInput = z.object({
  ticket: z.string(),
  option: z.number().optional(),
  text: z.string().optional(),
  confidence: z.number(),
  reason: z.string(),
  escalate: z.boolean().optional(),
  model: z.string().optional(),
});

const GUIDE_URI = `${PACKAGE}://guide`;
const CONFIG_URI = `${PACKAGE}://config`;

const MARKDOWN = 'text/markdown';

const clientInfo = z.object({ name: z.string() });

function promptArgs({ arguments: args }: Prompt) {
  const shape = args.map(({ name, description, required }) => {
    const value = z.string().describe(description);
    return [name, required ? value : value.optional()] as const;
  });
  return z.object(Object.fromEntries(shape));
}

function plain(flat: Flat): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(flat) }], structuredContent: flat };
}

function reply<T>(result: WithFollowUps<T>, flatten: (result: T) => Flat): CallToolResult {
  return plain(flatResult(result, flatten));
}

async function configIfValid(cwd: string): Promise<Config | undefined> {
  try {
    return await loadConfig(cwd);
  } catch (error) {
    if (error instanceof NotMyCallError) return undefined;
    throw error;
  }
}

function askDescription(config: Config | undefined): string {
  const kinds = config ? kindsOf(config) : [];
  const description = text('tool.ask_decider');
  if (kinds.length === 0) return description;
  return `${description} ${text('tool.ask_decider_kinds', { file: CONFIG_FILE, kinds: kinds.join(', ') })}`;
}

function clientName(server: McpServer, ctx: ServerContext): string | undefined {
  const envelope: Record<string, unknown> = ctx.mcpReq.envelope ?? {};
  return clientInfo.safeParse(envelope[CLIENT_INFO_META_KEY]).data?.name ?? server.server.getClientVersion()?.name;
}

function instructions(decider: AgentDecider | undefined, config: Config | undefined): string {
  if (decider === undefined) return text(config?.sources ? 'server.instructions_sources' : 'server.instructions');
  const { key: agent, roles, owner } = decider;
  return text('server.instructions_decider', { agent, roles: roles.join(', '), owner });
}

export async function createServer(options: ServerOptions, engine = new Engine(options)): Promise<McpServer> {
  const config = await configIfValid(options.cwd);
  const decider = options.agent === undefined ? undefined : config?.agents?.[options.agent];
  const server = new McpServer({ name: PACKAGE, version }, { instructions: instructions(decider, config) });
  const askedBy = (ctx: ServerContext) => options.agent ?? clientName(server, ctx);

  server.registerTool(
    'find_decision',
    { description: text(config?.sources ? 'tool.find_decision_sources' : 'tool.find_decision'), inputSchema: findInput },
    async (input, ctx) => reply(await engine.find({ ...input, askedBy: askedBy(ctx) }), findResult),
  );

  server.registerTool(
    'who_decides',
    { description: text('tool.who_decides'), inputSchema: whoInput },
    async (input) => reply(await engine.who(input), whoResult),
  );

  server.registerTool(
    'ask_decider',
    { description: askDescription(config), inputSchema: askInput },
    async (input, ctx) => {
      const { recommendation, why_urgent: whyUrgent, confirm_new: confirmNew, ...request } = input;
      const result = await engine.ask({
        ...request,
        recommendation: typeof recommendation === 'number' ? recommendation - 1 : recommendation,
        whyUrgent,
        confirmNew,
        askedBy: askedBy(ctx),
      });
      return reply(result, askResult);
    },
  );

  server.registerTool(
    'check_decision',
    { description: text('tool.check_decision'), inputSchema: checkInput },
    async ({ ticket, wait_seconds: waitSeconds, resolve }) =>
      reply(await engine.check({ ticket, waitSeconds, resolve }), checkResult),
  );

  server.registerTool(
    'record_decision',
    { description: text('tool.record_decision'), inputSchema: recordInput },
    async (input, ctx) => {
      const { said_by: saidBy, confirm_new: confirmNew, ...request } = input;
      return reply(await engine.record({ ...request, saidBy, confirmNew, askedBy: askedBy(ctx) }), recordResult);
    },
  );

  if (config?.sources) {
    server.registerTool(
      'list_gaps',
      { description: text('tool.list_gaps'), inputSchema: gapsInput },
      async ({ paths, limit = DEFAULTS.sources.gaps.limit }) => reply(await engine.gaps({ paths, limit }), gapsResult),
    );
  }

  if (decider) registerDeciderTools(server, options, engine, decider);

  server.registerResource(
    'guide',
    GUIDE_URI,
    { title: text('resource.guide_title'), description: text('resource.guide'), mimeType: MARKDOWN },
    (uri) => ({ contents: [{ uri: uri.href, mimeType: MARKDOWN, text: renderGuide(guideTopics()) }] }),
  );

  server.registerResource(
    'config',
    CONFIG_URI,
    { title: text('resource.config_title'), description: text('resource.config'), mimeType: MARKDOWN },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: MARKDOWN, text: await configExplained(options.cwd) }] }),
  );

  for (const prompt of PROMPTS) {
    const { name, title, description } = prompt;
    server.registerPrompt(name, { title, description, argsSchema: promptArgs(prompt) }, (values) => ({
      messages: [{ role: 'user', content: { type: 'text', text: prompt.message(values) } }],
    }));
  }

  return server;
}

async function answerAsAgent(
  engine: Engine,
  { cwd, now }: ServerOptions,
  { key, owner }: AgentDecider,
  input: z.infer<typeof answerQuestionInput>,
): Promise<AnswerOutcome> {
  const { ticket: id, option, text: words, confidence, reason, escalate, model } = input;
  const answer: AgentAnswer = { by: key, text: words, confidence, reason, escalate, model, at: isoTime(now()) };
  if (option !== undefined) answer.option = option - 1;
  try {
    await engine.answerAsAgent(id, answer);
  } catch (error) {
    if (!(error instanceof NotMyCallError)) throw error;
    return { status: 'refused', messages: error.message.split('\n') };
  }
  await engine.sync();
  const ticket = await new TicketStore(await stateDir(cwd)).get(id);
  const listed = await engine.list();
  const decision = 'decisions' in listed ? listed.decisions.find((found) => found.id === id) : undefined;
  if (decision?.decidedBy === key) {
    const awaiting = decision.state === 'assumed' ? (ticket?.decider ?? owner) : undefined;
    return { status: 'recorded', decision, awaiting };
  }
  return { status: 'handed_over', decider: ticket?.decider ?? owner, cause: escalate ? 'escalate' : 'unsure' };
}

function registerDeciderTools(server: McpServer, options: ServerOptions, engine: Engine, decider: AgentDecider): void {
  const { cwd } = options;
  server.registerTool(
    'list_questions',
    { description: text('tool.list_questions'), inputSchema: listQuestionsInput },
    async ({ limit }) => {
      const questions = (await new AgentInbox(await stateDir(cwd)).questions(decider.key)).slice(0, limit);
      const root = await repoRoot(cwd);
      const config = questions.length === 0 ? undefined : await configIfValid(cwd);
      const documents = config && sourceDocuments(root, config);
      const sources = await Promise.all(questions.map((ticket) => sourcesForAgent(root, documents, ticket)));
      return plain(questionsResult(questions, sources, decider));
    },
  );

  server.registerTool(
    'answer_question',
    { description: text('tool.answer_question'), inputSchema: answerQuestionInput },
    async (input) => plain(answerResult(await answerAsAgent(engine, options, decider, input))),
  );
}

export function syncWhileWaiting(engine: Engine, signal?: AbortSignal): Promise<void> {
  return engine.watch({ signal, onlyWhileWaiting: true });
}

/** Serves the tools over stdio. `--agent <key>` names the agent this session acts for, ahead of NOTMYCALL_AGENT. */
export function serve(args: string[] = []): void {
  const { values } = parseArgs({ args, options: { agent: { type: 'string' } } });
  const agent = values.agent || process.env[`${ENV_PREFIX}AGENT`] || undefined;
  const sleepWhileConnected = (ms: number) => delay(ms, undefined, { ref: false });
  let client: Promise<SlackApi> | undefined;
  const slack = () => (client ??= connectSlack(process.env[TOKEN_VARIABLE]));
  const options = { cwd: process.cwd(), now: () => new Date(), sleep: sleepWhileConnected, slack, agent };
  const engine = new Engine(options);
  void syncWhileWaiting(engine);
  serveStdio(() => createServer(options, engine));
}
