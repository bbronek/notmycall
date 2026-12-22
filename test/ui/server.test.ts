import { request as httpRequest } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import type { Action } from '../../src/ui/actions.js';
import type { Overview } from '../../src/ui/overview.js';
import { readAssets } from '../../src/ui/page.js';
import { serveUi, type UiServer } from '../../src/ui/server.js';

const TOKEN = 'k3y-for-the-tests-only-0123456789';

const overview: Overview = {
  repo: 'shop',
  me: 'alex',
  readOnly: false,
  generatedAt: '2027-03-02T12:00:00.000Z',
  people: [{ key: 'alex', name: 'Alex Kim', roles: ['tech-lead'] }],
  questions: [],
  agentAnswers: [],
  decisions: [],
};

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function call(
  port: number,
  {
    path = '/',
    method = 'GET',
    headers = {},
    body,
  }: { path?: string; method?: string; headers?: Record<string, string>; body?: string },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const sent = httpRequest(
      { host: '127.0.0.1', port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } },
      (response) => {
        let read = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (read += chunk));
        response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body: read }));
      },
    );
    sent.on('error', reject);
    sent.end(body);
  });
}

describe('the local page server', () => {
  let server: UiServer;
  let acted: Action[];

  afterEach(async () => {
    await server.close();
  });

  async function start(act: (action: Action) => Promise<string> = async () => 'Done.') {
    acted = [];
    server = await serveUi({
      token: TOKEN,
      assets: await readAssets(),
      overview: async () => overview,
      act: async (action) => {
        acted.push(action);
        return act(action);
      },
    });
    return server.port;
  }

  const withCookie = (port: number) => ({ cookie: `notmycall-${port}=${TOKEN}` });
  const write = (port: number, body: unknown, headers: Record<string, string> = {}) =>
    call(port, {
      path: '/api/action',
      method: 'POST',
      headers: { ...withCookie(port), 'content-type': 'application/json', 'x-notmycall-token': TOKEN, ...headers },
      body: JSON.stringify(body),
    });

  it('prints a link on 127.0.0.1 with a random port and the token in it', async () => {
    const port = await start();

    expect(port).toBeGreaterThan(0);
    expect(server.url).toBe(`http://127.0.0.1:${port}/?token=${TOKEN}`);
  });

  it('trades the token in the link for a cookie, then serves the page with a strict policy', async () => {
    const port = await start();

    const first = await call(port, { path: `/?token=${TOKEN}` });
    expect(first.status).toBe(303);
    expect(first.headers.location).toBe('/');
    expect(first.headers['set-cookie']).toEqual([`notmycall-${port}=${TOKEN}; HttpOnly; SameSite=Strict; Path=/`]);

    const page = await call(port, { headers: withCookie(port) });
    expect(page.status).toBe(200);
    expect(page.body).toContain('<title>shop decisions</title>');
    expect(page.body).toContain(`<meta name="notmycall-token" content="${TOKEN}">`);
    expect(page.headers['content-security-policy']).toMatch(
      /^default-src 'none'; style-src 'sha256-[^']+'; script-src 'sha256-[^']+'; connect-src 'self'/,
    );
    expect(page.headers['access-control-allow-origin']).toBeUndefined();
  });

  it.each([
    ['no token', {}],
    ['a wrong token in the link', { path: '/?token=guess' }],
    ['a wrong cookie', { headers: { cookie: 'notmycall-1=guess' } }],
  ])('refuses a request with %s', async (_, given) => {
    const port = await start();

    const refused = await call(port, given);

    expect(refused.status).toBe(401);
    expect(refused.body).toBe(text('ui.token_missing', { bin: 'notmycall' }));
  });

  it.each(['evil.example:80', 'localhost.evil.example', '127.0.0.1:1'])(
    'refuses a request whose Host is %s, as a rebound name would send',
    async (host) => {
      const port = await start();

      const refused = await call(port, { path: `/?token=${TOKEN}`, headers: { host } });

      expect(refused.status).toBe(403);
    },
  );

  it('runs an action and returns what it did with the new overview', async () => {
    const port = await start();

    const done = await write(port, { action: 'cancel', id: '2027-03-02-webhook-retries' });

    expect(done.status).toBe(200);
    expect(JSON.parse(done.body)).toEqual({ message: 'Done.', overview });
    expect(acted).toEqual([{ action: 'cancel', id: '2027-03-02-webhook-retries' }]);
  });

  it.each([
    ['without the token header', { 'x-notmycall-token': '' }],
    ['from another origin', { origin: 'http://evil.example' }],
  ])('refuses a write %s', async (_, headers) => {
    const port = await start();

    const refused = await write(port, { action: 'cancel', id: '2027-03-02-webhook-retries' }, headers);

    expect(refused.status).toBe(403);
    expect(acted).toEqual([]);
  });

  it('refuses a write that is not JSON', async () => {
    const port = await start();

    const refused = await write(port, {}, { 'content-type': 'text/plain' });

    expect(refused.status).toBe(415);
    expect(acted).toEqual([]);
  });

  it('answers a request it has taken before it stops', async () => {
    const acting = Promise.withResolvers<void>();
    const outcome = Promise.withResolvers<string>();
    const port = await start(() => {
      acting.resolve();
      return outcome.promise;
    });
    const answered = write(port, { action: 'cancel', id: '2027-03-02-webhook-retries' });
    await acting.promise;

    const stopped = server.close();
    outcome.resolve('Withdrawn.');

    expect(JSON.parse((await answered).body)).toEqual({ message: 'Withdrawn.', overview });
    await stopped;
  });

  it('answers only what it serves', async () => {
    const port = await start();

    expect((await call(port, { path: '/ui.js', headers: withCookie(port) })).status).toBe(404);
    expect((await call(port, { method: 'POST', headers: withCookie(port) })).status).toBe(404);
  });
});
