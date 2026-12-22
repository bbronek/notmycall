import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { soloConfig } from '../src/config.js';
import type { Answer, Ticket, Transport, TransportContext } from '../src/types.js';
import { removeFolder } from './remove-folder.js';

const ROOT = resolve(import.meta.dirname, '..');
const guide = readFileSync(join(ROOT, 'CONTRIBUTING.md'), 'utf8').replaceAll('\r\n', '\n');
const SERVICE = 'https://decisions.example.com/questions';

const question: Ticket = {
  id: '2026-12-17-guest-checkout',
  title: 'guest checkout',
  question: 'Should guests be able to check out without an account?',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  priority: 'blocking',
  decider: 'priya',
  because: 'priya holds the role product, which owns scope.',
  askedAt: '2026-12-17T10:00:00.000Z',
  transport: 'webhook',
};

const context: TransportContext = { config: soloConfig('priya'), cwd: ROOT, now: () => new Date(question.askedAt) };

function reply(fields: object) {
  return { by: 'priya', at: '2026-12-17T10:14:00.000Z', ...fields };
}

type WebhookTransport = new (url: string, fetch: typeof globalThis.fetch) => Transport;

function fakeService() {
  const questions: unknown[] = [];
  const replies = new Map<string, object>();
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      questions.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 201 });
    }
    const reply = replies.get(url);
    return reply ? Response.json(reply) : new Response(null, { status: 404 });
  };
  return { fetch, questions, replies };
}

function exampleIn(heading: string): string {
  const start = guide.indexOf(`\n## ${heading}\n`);
  const end = guide.indexOf('\n## ', start + 1);
  const example = /```ts\n([\s\S]*?)```/.exec(guide.slice(start, end))?.[1];
  if (start === -1 || example === undefined) throw new Error(`CONTRIBUTING.md has no TypeScript example in ${heading}`);
  return example;
}

function placeExample(heading: string, ...path: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'notmycall-'));
  cpSync(join(ROOT, 'src'), join(dir, 'src'), { recursive: true });
  const file = join(dir, 'src', ...path);
  writeFileSync(file, exampleIn(heading));
  return { dir, file };
}

async function compile(dir: string, file: string): Promise<string> {
  const project = join(dir, 'tsconfig.json');
  writeFileSync(
    project,
    JSON.stringify({
      extends: join(ROOT, 'tsconfig.json'),
      compilerOptions: { typeRoots: [join(ROOT, 'node_modules', '@types')] },
      files: [file],
      include: [],
    }),
  );
  const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  const { stdout } = await promisify(execFile)(process.execPath, [tsc, '--project', project]).catch(
    (error: { stdout: string }) => error,
  );
  return stdout;
}

describe('the transport example in CONTRIBUTING.md', () => {
  let dir: string;
  let file: string;

  beforeAll(() => {
    ({ dir, file } = placeExample('Write a transport in one file', 'transports', 'webhook.ts'));
  });

  afterAll(() => {
    removeFolder(dir);
  });

  it('compiles under the options of the repo', async () => {
    expect(await compile(dir, file)).toBe('');
  });

  async function load() {
    const { WebhookTransport } = (await import(pathToFileURL(file).href)) as { WebhookTransport: WebhookTransport };
    const service = fakeService();
    return { service, transport: new WebhookTransport(SERVICE, service.fetch) };
  }

  it('posts the question as JSON', async () => {
    const { service, transport } = await load();
    expect(transport.name).toBe('webhook');
    expect(await transport.post(question, context)).toBeUndefined();
    expect(service.questions).toEqual([
      { id: question.id, question: question.question, options: ['Yes, email only', 'No, account required'] },
    ]);
  });

  it('reads back nothing until the decider answers, then their answer on every poll', async () => {
    const { service, transport } = await load();
    expect(await transport.poll(question, context)).toBeNull();

    service.replies.set(`${SERVICE}/${question.id}`, reply({ option: 1, text: 'B2B only' }));
    const answer: Answer = { ...reply({ option: 1, text: 'B2B only' }), via: 'reply' };
    expect(await transport.poll(question, context)).toEqual(answer);
    expect(await transport.poll(question, context)).toEqual(answer);
  });

  it('ignores an answer from anyone but the decider', async () => {
    const { service, transport } = await load();
    service.replies.set(`${SERVICE}/${question.id}`, reply({ by: 'jordan', option: 0 }));
    expect(await transport.poll(question, context)).toBeNull();
  });
});

describe('the setup in CONTRIBUTING.md', () => {
  const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');

  it('says to build and link first, since the MCP server of the repo runs the compiled binary from PATH', () => {
    const server = JSON.parse(read('.mcp.json')).mcpServers.notmycall;
    const bin = JSON.parse(read('package.json')).bin.notmycall;
    const { outDir } = JSON.parse(read('tsconfig.build.json')).compilerOptions;
    expect([server.command, ...server.args]).toEqual(['notmycall', 'mcp']);
    expect(bin).toBe(`${outDir}/cli.js`);

    const setup = guide.slice(guide.indexOf('\n## A green test run'), guide.indexOf('\n## Where things live'));
    expect(setup).toContain('`.mcp.json`');
    expect(setup).toContain('`npm run build` and `npm link`');
  });
});
