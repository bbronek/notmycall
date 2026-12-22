import { type ChildProcess, type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { promisify } from 'node:util';
import { DEFAULTS } from './defaults.js';
import { ENV_PREFIX } from './names.js';
import { text } from './texts.js';
import { TOKEN_VARIABLE } from './transports/slack.js';
import type { DecideRequest } from './types.js';
import { escaped, isObject } from './values.js';

const run = promisify(execFile);

/** Set to 1 for every adapter command, so a command that asks a question in turn can be refused as a loop. */
export const DEPTH_VARIABLE = `${ENV_PREFIX}DEPTH`;

export interface AdapterOptions {
  /** The directory the command runs in: the repo root. */
  cwd: string;
  env: Record<string, string | undefined>;
  timeoutMs: number;
}

type AdapterResult = { ok: true; response: Record<string, unknown> } | { ok: false; error: string };

const INVISIBLE = /(?! )[\p{C}\p{Z}]/gu;

/** The argv as a person would type it, with every character that a terminal would not show written out. */
export function commandLine(argv: string[]): string {
  return argv.map((arg) => (/^[\w@%+=:,./\\-]+$/.test(arg) ? arg : escaped(JSON.stringify(arg), INVISIBLE))).join(' ');
}

function withoutToken(env: AdapterOptions['env']): AdapterOptions['env'] {
  return Object.fromEntries(Object.entries(env).filter(([name]) => name.toUpperCase() !== TOKEN_VARIABLE));
}

function parse(output: string): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(output.replace(/^\uFEFF/, ''));
  } catch {
    return undefined;
  }
  return isObject(value) && typeof value.ok === 'boolean' ? value : undefined;
}

function descendants(pid: number, processes: string): number[] {
  const pairs = processes.trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number));
  const found = [pid];
  for (const parent of found) for (const [id, of] of pairs) if (of === parent) found.push(id!);
  return found.slice(1);
}

async function killTree(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    await run('taskkill', ['/pid', `${child.pid}`, '/t', '/f'], { windowsHide: true }).catch(() => undefined);
  } else {
    const { stdout } = await run('ps', ['-A', '-o', 'pid=,ppid=']).catch(() => ({ stdout: '' }));
    for (const pid of descendants(child.pid!, stdout)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        continue;
      }
    }
  }
  child.kill('SIGKILL');
}

/**
 * Runs `argv` without a shell, writes `request` to its stdin as JSON and reads one JSON response from its stdout. Never
 * throws: a command that cannot start, exits non-zero, outlasts `timeoutMs`, prints anything but one response, or
 * answers `ok: false` comes back as a failure that says why. A command it stops has exited by the time it returns.
 */
export function runAdapter(argv: string[], request: DecideRequest, options: AdapterOptions): Promise<AdapterResult> {
  const command = commandLine(argv);
  const { outputMaxBytes } = DEFAULTS.adapters;
  return new Promise((resolve) => {
    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const settle = (result: AdapterResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const fail = (error: string) => settle({ ok: false, error });

    let child: ChildProcessByStdio<Writable, Readable, null>;
    try {
      child = spawn(argv[0]!, argv.slice(1), {
        cwd: options.cwd,
        env: { ...withoutToken(options.env), [DEPTH_VARIABLE]: '1' },
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch (error) {
      fail(text('adapter.start', { command, reason: (error as Error).message }));
      return;
    }
    let stopped: string | undefined;
    const stop = (error: string) => {
      stopped = error;
      clearTimeout(timer);
      child.stdout.pause();
      void killTree(child).then(() => {
        child.stdin.destroy();
        child.stdout.destroy();
      });
    };

    timer = setTimeout(() => {
      stop(text('adapter.timeout', { command, seconds: options.timeoutMs / 1000 }));
    }, options.timeoutMs);
    timer.unref();

    child.on('error', (error) => fail(text('adapter.start', { command, reason: error.message })));
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk: Buffer) => {
      if (stopped !== undefined) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > outputMaxBytes) {
        stop(text('adapter.output_too_long', { command, max: outputMaxBytes }));
        return;
      }
      stdout.push(chunk);
    });
    child.on('close', (code, signal) => {
      if (stopped !== undefined) return fail(stopped);
      if (code === null) return fail(text('adapter.killed', { command, signal: signal ?? '' }));
      if (code !== 0) return fail(text('adapter.exit', { command, code }));
      const response = parse(Buffer.concat(stdout).toString('utf8'));
      if (response === undefined) return fail(text('adapter.invalid', { command }));
      if (!response.ok) {
        const error = typeof response.error === 'string' ? response.error.trim() : '';
        if (error === '') return fail(text('adapter.error_unexplained', { command }));
        return fail(text('adapter.error', { command, error }));
      }
      settle({ ok: true, response });
    });

    child.stdin.end(`${JSON.stringify(request)}\n`);
  });
}
