import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SyncResult } from '../../src/engine.js';
import { type AskRequest, NotMyCallError } from '../../src/types.js';
import { engineRepo, fakeClock, isolateFromGit } from './repo.js';

isolateFromGit();

const ASKED = '2027-01-12T10:09:41Z';
const MINUTE = 60_000;
const example = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'example.yml'), 'utf8');

const guestCheckout: AskRequest = {
  question: 'Should guests be able to check out without an account?',
  title: 'guest checkout',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  kind: 'scope',
  paths: ['app/checkout/cart.rb'],
};

describe('Engine.watch', () => {
  let repo: ReturnType<typeof engineRepo>;

  afterEach(() => {
    repo.remove();
  });

  function stopAfter(minutes: number, during?: (minute: number) => Promise<void>) {
    const stop = new AbortController();
    const clock = fakeClock(ASKED, async (elapsed) => {
      await during?.(elapsed / MINUTE);
      if (elapsed >= minutes * MINUTE) stop.abort();
    });
    return { clock, signal: stop.signal };
  }

  it('syncs every minute until stopped, and only while a blocking or urgent question is open when asked to', async () => {
    repo = engineRepo(example);
    await repo.engine(fakeClock(ASKED)).ask(guestCheckout);
    const all: SyncResult[] = [];
    const waiting: SyncResult[] = [];

    const every = stopAfter(3);
    await repo.engine(every.clock).watch({ signal: every.signal, onSync: (result) => all.push(result) });
    const urgent: AskRequest = { ...guestCheckout, title: 'checkout outage', confirmNew: true };
    const whileWaiting = stopAfter(4, async (minute) => {
      if (minute !== 2) return;
      await repo.engine(fakeClock(ASKED)).ask({ ...urgent, priority: 'urgent', whyUrgent: 'Guests cannot pay.' });
    });
    await repo
      .engine(whileWaiting.clock)
      .watch({ signal: whileWaiting.signal, onlyWhileWaiting: true, onSync: (result) => waiting.push(result) });

    expect(every.clock.slept).toEqual([MINUTE, MINUTE, MINUTE]);
    expect(all).toEqual(Array(3).fill({ recorded: [] }));
    expect(whileWaiting.clock.slept).toEqual([MINUTE, MINUTE, MINUTE, MINUTE]);
    expect(waiting).toHaveLength(2);
  });

  it('skips a tick that fails, as on an invalid NOTMYCALL.yml, and keeps watching', async () => {
    repo = engineRepo(example);
    const errors: unknown[] = [];
    let synced = 0;
    const { clock, signal } = stopAfter(3, async (minute) => {
      if (minute === 1) repo.write('NOTMYCALL.yml', 'version: 2\n');
      if (minute === 2) repo.write('NOTMYCALL.yml', example);
    });

    await repo.engine(clock).watch({ signal, onSync: () => synced++, onError: (error) => errors.push(error) });

    expect(synced).toBe(2);
    expect(errors).toEqual([expect.any(NotMyCallError)]);
  });

  it('returns as soon as it is stopped, without waiting out the minute', async () => {
    repo = engineRepo(example);
    const stop = new AbortController();
    let synced = 0;
    const sleepUntilStopped = () => {
      stop.abort();
      return new Promise<void>(() => {});
    };

    const engine = repo.engine({ ...fakeClock(ASKED), sleep: sleepUntilStopped });
    await engine.watch({ signal: stop.signal, onSync: () => synced++ });

    expect(synced).toBe(1);
  });
});
