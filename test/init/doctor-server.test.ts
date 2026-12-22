import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { runDoctor } from '../../src/init.js';
import type * as mcp from '../../src/mcp.js';
import { text } from '../../src/texts.js';
import { createRepo } from '../git-repo.js';
import { fakeClock, isolateFromGit } from '../engine/repo.js';

isolateFromGit();

const clock = fakeClock('2027-01-12T10:09:41Z');

const server = vi.hoisted(() => ({ start: undefined as undefined | (() => Promise<never>) }));

vi.mock('../../src/mcp.js', async (importOriginal) => {
  const actual = await importOriginal<typeof mcp>();
  return {
    ...actual,
    createServer: (options: mcp.ServerOptions) => server.start?.() ?? actual.createServer(options),
  };
});

describe('runDoctor, the server check', () => {
  const repo = createRepo();
  const root = repo.git('rev-parse', '--show-toplevel').trim();

  afterAll(() => {
    repo.remove();
  });

  afterEach(() => {
    server.start = undefined;
    vi.useRealTimers();
  });

  it('names the error when the server cannot start', async () => {
    server.start = () => Promise.reject(new Error('EACCES: permission denied, scandir decisions'));

    expect((await runDoctor(root, clock)).checks[3]).toEqual({
      check: 'server',
      ok: false,
      fix: text('doctor.server_error', { reason: 'EACCES: permission denied, scandir decisions', bin: 'notmycall' }),
    });
  });

  it('fails when the server takes more than three seconds to list its tools', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { promise: started, resolve } = Promise.withResolvers<void>();
    server.start = () => {
      resolve();
      return new Promise<never>(() => {});
    };

    const result = runDoctor(root, clock);
    await started;
    await vi.advanceTimersByTimeAsync(3000);

    expect((await result).checks[3]).toEqual({
      check: 'server',
      ok: false,
      fix: text('doctor.server_slow', { seconds: 3, bin: 'notmycall' }),
    });
  });
});
