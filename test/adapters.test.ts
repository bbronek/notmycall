import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AdapterOptions, commandLine, DEPTH_VARIABLE, runAdapter } from '../src/adapters.js';
import { TOKEN_VARIABLE } from '../src/transports/slack.js';
import type { DecideRequest } from '../src/types.js';
import { removeFolder } from './remove-folder.js';

const FIXTURES = join(import.meta.dirname, 'fixtures', 'adapters');
const ECHO = [process.execPath, join(FIXTURES, 'echo.mjs')];
const fail = (how: string) => [process.execPath, join(FIXTURES, 'fail.mjs'), how];

const request: DecideRequest = {
  v: 1,
  op: 'decide',
  ticket: {
    id: '2027-03-02-webhook-retries',
    title: 'webhook retries',
    question: 'Retry failed webhooks three or five times?',
    options: ['Three', 'Five'],
    recommendation: 1,
    kind: 'architecture',
    priority: 'blocking',
    decider: 'release',
    because: 'release holds the role tech-lead, which owns architecture.',
    askedBy: 'alex',
    askedAt: '2027-03-02T10:13:41.000Z',
    transport: 'local',
  },
  route: { decider: 'release', because: 'release holds the role tech-lead, which owns architecture.' },
  sources: [],
};

describe('runAdapter', { timeout: 15_000 }, () => {
  let dir: string;
  let options: AdapterOptions;

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'notmycall-adapter-')));
    options = { cwd: dir, env: { PATH: process.env.PATH }, timeoutMs: 10_000 };
  });

  afterEach(() => {
    removeFolder(dir);
  });

  it('sends one JSON request on stdin and reads one response from stdout, in the given directory', async () => {
    const result = await runAdapter(ECHO, request, options);

    expect(result).toMatchObject({ ok: true, response: { ok: true, request, cwd: dir } });
  });

  it('runs the command with NOTMYCALL_DEPTH set to 1 on top of the given environment', async () => {
    const result = await runAdapter(ECHO, request, { ...options, env: { ...options.env, NOTMYCALL_USER: 'alex' } });

    expect(result).toMatchObject({ ok: true, response: { env: { [DEPTH_VARIABLE]: '1', NOTMYCALL_USER: 'alex' } } });
  });

  it.each([TOKEN_VARIABLE, TOKEN_VARIABLE.toLowerCase()])('keeps %s from the command', async (name) => {
    const env = { ...options.env, [name]: 'xoxb', OTHER: 'passed' };
    const result = await runAdapter(ECHO, request, { ...options, env });

    expect(result).toMatchObject({ ok: true, response: { names: expect.arrayContaining(['OTHER']) } });
    expect(result).not.toMatchObject({ response: { names: expect.arrayContaining([name]) } });
  });

  it('passes every argument as it is written, with no shell to expand it', async () => {
    const args = ['$(echo hi)', '; exit 1', '*', '%PATH%', 'two words', '"quoted"'];

    const result = await runAdapter([...ECHO, ...args], request, options);

    expect(result).toMatchObject({ ok: true, response: { argv: args } });
  });

  it('reads a response written with a byte order mark and a CRLF line ending', async () => {
    expect(await runAdapter(fail('crlf'), request, options)).toEqual({
      ok: true,
      response: { ok: true, hits: [] },
    });
  });

  it('reports a non-zero exit as a failure', async () => {
    expect(await runAdapter(fail('exit'), request, options)).toEqual({
      ok: false,
      error: `${commandLine(fail('exit'))} exited with code 3.`,
    });
  });

  it('stops a command that gives no answer within the timeout', async () => {
    const started = Date.now();

    const result = await runAdapter(fail('hang'), request, { ...options, timeoutMs: 1500 });

    expect(result).toEqual({
      ok: false,
      error: `${commandLine(fail('hang'))} gave no answer within 1.5 seconds.`,
    });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it.each(['not json', '[1, 2]', '{ "answer": 1 }', '{ "ok": true } { "ok": true }', ''])(
    'reports the output %j as invalid',
    async (output) => {
      expect(await runAdapter(fail(output), request, options)).toMatchObject({
        ok: false,
        error: `${commandLine(fail(output))} did not print one JSON object with ok set to true or false.`,
      });
    },
  );

  it('stops a command that prints more than the output allows', async () => {
    expect(await runAdapter(fail('flood'), request, options)).toMatchObject({
      ok: false,
      error: `${commandLine(fail('flood'))} printed more than 1048576 bytes.`,
    });
  });

  it('returns once the command it stopped has exited, with no process of that command left running', async () => {
    await runAdapter(fail('flood-with-child'), request, options);

    const [command, child] = JSON.parse(readFileSync(join(dir, 'pids'), 'utf8')) as [number, number];
    expect(() => process.kill(command, 0)).toThrow('ESRCH');
    await vi.waitFor(() => expect(() => process.kill(child, 0)).toThrow('ESRCH'), { timeout: 5000 });
  });

  it('passes on the error of a command that answers ok: false', async () => {
    expect(await runAdapter(fail('refuse'), request, options)).toEqual({
      ok: false,
      error: `${commandLine(fail('refuse'))} could not answer: The model quota is used up.`,
    });
    expect(await runAdapter(fail('refuse-silently'), request, options)).toMatchObject({
      error: `${commandLine(fail('refuse-silently'))} answered ok: false without saying why.`,
    });
  });

  it('reports a command that cannot start', async () => {
    const missing = [join(dir, 'no-such-decider'), '--answer'];

    const result = await runAdapter(missing, request, options);

    expect(result).toMatchObject({ ok: false });
    expect(result.ok || result.error).toContain(`Cannot start ${commandLine(missing)}: `);
  });
});

