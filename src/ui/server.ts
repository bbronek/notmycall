import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BIN } from '../names.js';
import { text } from '../texts.js';
import { NotMyCallError } from '../types.js';
import { type Action, parseAction } from './actions.js';
import type { Overview } from './overview.js';
import { type Assets, contentSecurityPolicy, renderPage } from './page.js';

const HOST = '127.0.0.1';
const TOKEN_HEADER = 'x-notmycall-token';
const BODY_LIMIT = 64 * 1024;

interface UiOptions {
  /** 0, the default, picks a free port. */
  port?: number;
  /** Required in the link, then in a cookie, on every request, and in a header on every write. */
  token?: string;
  assets: Assets;
  overview: () => Promise<Overview>;
  act: (action: Action) => Promise<string>;
}

export interface UiServer {
  port: number;
  /** The link to print, with the token in it. */
  url: string;
  /** Answers the requests it has already taken, then drops every connection. */
  close: () => Promise<void>;
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function newToken(): string {
  return randomBytes(24).toString('base64url');
}

function same(given: string | undefined, token: string): boolean {
  if (given === undefined) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function cookie(request: IncomingMessage, name: string): string | undefined {
  for (const pair of (request.headers.cookie ?? '').split(';')) {
    const at = pair.indexOf('=');
    if (at !== -1 && pair.slice(0, at).trim() === name) return pair.slice(at + 1).trim();
  }
  return undefined;
}

function send(
  response: ServerResponse,
  status: number,
  type: string,
  body: string,
  headers: Record<string, string> = {},
) {
  response.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'cross-origin-resource-policy': 'same-origin',
    ...headers,
  });
  response.end(body);
}

function sendJson(response: ServerResponse, status: number, value: unknown) {
  send(response, status, 'application/json; charset=utf-8', JSON.stringify(value));
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  if (!(request.headers['content-type'] ?? '').startsWith('application/json')) {
    throw new HttpError(415, text('ui.action_invalid'));
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new HttpError(413, text('ui.action_invalid'));
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new HttpError(400, text('ui.action_invalid'));
  }
}

/**
 * Serves the page on 127.0.0.1 only. A request must name this server as its Host, which stops DNS rebinding, and carry
 * the token; a write must also carry it in a header, which no other site can set. Actions run one at a time.
 */
export async function serveUi({ port = 0, token = newToken(), assets, overview, act }: UiOptions): Promise<UiServer> {
  let queue: Promise<unknown> = Promise.resolve();
  const unanswered = new Set<ServerResponse>();
  const server = createServer((request, response) => {
    unanswered.add(response);
    response.once('close', () => unanswered.delete(response));
    handle(request, response).catch((error: unknown) => {
      if (error instanceof HttpError) return sendJson(response, error.status, { error: error.message });
      if (error instanceof NotMyCallError) return sendJson(response, 400, { error: error.explained });
      sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
    });
  });

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { port: bound } = server.address() as AddressInfo;
    const hosts = [`${HOST}:${bound}`, `localhost:${bound}`];
    if (!hosts.includes(request.headers.host ?? '')) {
      return send(response, 403, 'text/plain; charset=utf-8', text('ui.host_refused'));
    }
    const url = new URL(request.url ?? '/', `http://${request.headers.host}`);
    const name = `notmycall-${bound}`;
    const fromLink = same(url.searchParams.get('token') ?? undefined, token);
    if (!fromLink && !same(cookie(request, name), token)) {
      return send(response, 401, 'text/plain; charset=utf-8', text('ui.token_missing', { bin: BIN }));
    }
    if (url.pathname === '/' && request.method === 'GET') {
      if (fromLink) {
        const set = `${name}=${token}; HttpOnly; SameSite=Strict; Path=/`;
        return send(response, 303, 'text/plain; charset=utf-8', '', { location: '/', 'set-cookie': set });
      }
      const page = renderPage(await overview(), assets, token);
      return send(response, 200, 'text/html; charset=utf-8', page, {
        'content-security-policy': contentSecurityPolicy(assets, true),
      });
    }
    if (url.pathname === '/api/action' && request.method === 'POST') {
      const { origin, [TOKEN_HEADER]: header } = request.headers;
      const foreign = origin !== undefined && !hosts.some((host) => origin === `http://${host}`);
      if (foreign || typeof header !== 'string' || !same(header, token)) {
        return sendJson(response, 403, { error: text('ui.token_missing', { bin: BIN }) });
      }
      const action = parseAction(await readBody(request));
      const run = queue.then(async () => ({ message: await act(action), overview: await overview() }));
      queue = run.catch(() => undefined);
      return sendJson(response, 200, await run);
    }
    return send(response, 404, 'text/plain; charset=utf-8', text('ui.not_found', { bin: BIN }));
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const { port: bound } = server.address() as AddressInfo;
  return {
    port: bound,
    url: `http://${HOST}:${bound}/?token=${token}`,
    close: async () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      await Promise.all([...unanswered].map((response) => once(response, 'close')));
      server.closeAllConnections();
      await closed;
    },
  };
}
