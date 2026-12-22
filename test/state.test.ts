import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { stateDir, syncDue, TicketStore } from '../src/state.js';
import { NotMyCallError, type Ticket } from '../src/types.js';
import { createRepo } from './git-repo.js';
import { removeFolder } from './remove-folder.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

// As Windows does while another program, such as a virus scanner, briefly holds the target open.
function refuseRenames(times: number) {
  const locked = () => Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
  for (let n = 0; n < times; n++) {
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw locked();
    });
    vi.mocked(rename).mockImplementationOnce(async () => {
      throw locked();
    });
  }
}

afterEach(() => {
  vi.mocked(renameSync).mockReset();
  vi.mocked(rename).mockReset();
});

function ticket(id: string, askedAt: string, question = 'Should guests check out without an account?'): Ticket {
  return {
    id,
    question,
    priority: 'can-wait',
    decider: 'me',
    because: 'me decides everything in solo mode.',
    askedAt,
    transport: 'local',
  };
}

// Git exports GIT_DIR to hooks and rebase --exec; inherited, it would resolve every temporary repository to the
// repository under test.
beforeAll(() => {
  for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) vi.stubEnv(name, undefined);
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe('stateDir', () => {
  it('shares tickets between worktrees of the same clone', async () => {
    const repo = createRepo();
    try {
      repo.commit('initial');
      const main = repo.git('rev-parse', '--show-toplevel').trim();
      repo.git('worktree', 'add', '--quiet', '--detach', 'second');
      const first = new TicketStore(await stateDir(main));
      const second = new TicketStore(await stateDir(join(main, 'second')));

      await first.save(ticket('guest-checkout', '2026-12-17T10:00:00.000Z'));
      expect(await second.get('guest-checkout')).toEqual(ticket('guest-checkout', '2026-12-17T10:00:00.000Z'));
      expect((await second.list()).map((open) => open.id)).toEqual(['guest-checkout']);

      await second.remove('guest-checkout');
      expect(await first.list()).toEqual([]);
      expect(await stateDir(main)).toBe(join(main, '.git', 'notmycall'));
    } finally {
      repo.remove();
    }
  });

  it('stops when git cannot run inside a repo, instead of keeping state in the working directory', async () => {
    const repo = createRepo();
    const path = process.env.PATH;
    try {
      const root = repo.git('rev-parse', '--show-toplevel').trim();
      mkdirSync(join(root, 'app'));
      vi.stubEnv('PATH', join(root, 'no-git-here'));

      const found = stateDir(join(root, 'app'));

      await expect(found).rejects.toBeInstanceOf(NotMyCallError);
      await expect(found).rejects.toThrow(`git cannot run in ${resolve(root)}: `);
    } finally {
      vi.stubEnv('PATH', path);
      repo.remove();
    }
  });

  it.skipIf(process.platform === 'win32')('keeps the state from other users, also when an older version made it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'notmycall-'));
    const open = () => statSync(join(dir, '.notmycall')).mode & 0o077;
    try {
      await new TicketStore(await stateDir(dir)).save(ticket('guest-checkout', '2026-12-17T10:00:00.000Z'));
      expect(open()).toBe(0);

      chmodSync(join(dir, '.notmycall'), 0o755);
      await stateDir(dir);
      expect(open()).toBe(0);
    } finally {
      removeFolder(dir);
    }
  });

  it.each(['.', 'tickets'])('refuses a state directory that an archive brought along as a link, at %s', async (name) => {
    const dir = mkdtempSync(join(tmpdir(), 'notmycall-'));
    const outside = mkdtempSync(join(tmpdir(), 'notmycall-'));
    const link = join(dir, '.notmycall', name);
    try {
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(outside, link, 'junction');

      await expect(stateDir(dir)).rejects.toThrow(`${link} is a link that leads out of `);
    } finally {
      removeFolder(dir);
      removeFolder(outside);
    }
  });

  it('keeps state in .notmycall of the working directory outside git', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'notmycall-'));
    try {
      expect(await stateDir(dir)).toBe(join(dir, '.notmycall'));
    } finally {
      removeFolder(dir);
    }
  });
});

describe('TicketStore', () => {
  let dir: string;
  let store: TicketStore;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'notmycall-'));
    store = new TicketStore(dir);
  });

  afterAll(() => {
    removeFolder(dir);
  });

  it('lists open tickets oldest first', async () => {
    await store.save(ticket('refund-policy', '2026-12-17T10:00:00.000Z'));
    await store.save(ticket('trial-length', '2026-12-17T09:00:00.000Z'));
    await store.save(ticket('guest-checkout', '2026-12-17T12:00:00.000Z'));
    expect((await store.list()).map((open) => open.id)).toEqual(['trial-length', 'refund-policy', 'guest-checkout']);
  });

  it('replaces a saved ticket whole and leaves no temporary file behind', async () => {
    const reworded = ticket('reworded', '2026-12-17T10:00:00.000Z', 'Who may refund a paid order?');
    await store.save({ ...reworded, question: 'Who may refund an order?', context: 'Refunds are manual today.' });
    await store.save(reworded);
    expect(await store.get('reworded')).toEqual(reworded);
    expect(readdirSync(join(dir, 'tickets')).filter((file) => !file.endsWith('.json'))).toEqual([]);
  });

  it('saves a ticket over a file that another program briefly holds open on Windows', async () => {
    const reworded = ticket('held-open', '2026-12-17T10:00:00.000Z', 'Who may refund a paid order?');
    await store.save({ ...reworded, question: 'Who may refund an order?' });
    refuseRenames(2);
    await store.save(reworded);
    expect(await store.get('held-open')).toEqual(reworded);
  });

  it('lets the process close its own handle on a ticket while the save waits to replace it', async () => {
    const reworded = ticket('read-meanwhile', '2026-12-17T10:00:00.000Z', 'Who may refund a paid order?');
    await store.save({ ...reworded, question: 'Who may refund an order?' });
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    // As Windows does while a read in this process holds the ticket open until the event loop's next turn.
    let open = true;
    const renameUnlessOpen: typeof renameSync = (from, to) => {
      if (!open) return fs.renameSync(from, to);
      setImmediate(() => {
        open = false;
      });
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    };
    vi.mocked(renameSync).mockImplementation(renameUnlessOpen);
    vi.mocked(rename).mockImplementation(async (from, to) => renameUnlessOpen(from, to));

    await store.save(reworded);
    expect(await store.get('read-meanwhile')).toEqual(reworded);
  });

  it('leaves a file that holds no ticket out of the list, and names it when that ticket is read', async () => {
    const own = mkdtempSync(join(tmpdir(), 'notmycall-'));
    try {
      const tickets = new TicketStore(own);
      await tickets.save(ticket('guest-checkout', '2026-12-17T10:00:00.000Z'));
      writeFileSync(join(own, 'tickets', 'notes.json'), '{ not json');
      writeFileSync(join(own, 'tickets', 'refund-policy.json'), '{ "id": "refund-policy" }\n');

      expect(await tickets.list()).toEqual([ticket('guest-checkout', '2026-12-17T10:00:00.000Z')]);
      const file = join(own, 'tickets', 'notes.json');
      await expect(tickets.get('notes')).rejects.toThrow(
        new NotMyCallError(`${file} holds no ticket. Fix its JSON, or delete the file to drop that question.`),
      );
    } finally {
      removeFolder(own);
    }
  });

  it('lets one caller deliver a ticket, until it is released or the ticket removed', async () => {
    const claim = () => store.claimDelivery('pricing-tiers', new Date('2026-12-17T10:00:00.000Z'));
    await store.save(ticket('pricing-tiers', '2026-12-17T10:00:00.000Z'));

    expect((await Promise.all([claim(), claim()])).filter(Boolean)).toHaveLength(1);
    await store.releaseDelivery('pricing-tiers');
    expect(await claim()).toBe(true);
    await store.remove('pricing-tiers');
    expect(await claim()).toBe(true);
    expect((await store.list()).map(({ id }) => id)).not.toContain('pricing-tiers');
    await store.releaseDelivery('pricing-tiers');
  });

  it('takes over a claim left by a process that stopped, once it is stale', async () => {
    const claim = (at: string) => store.claimDelivery('trial-length', new Date(at));
    await claim('2026-12-17T10:00:00.000Z');

    expect(await claim('2026-12-17T10:04:59.000Z')).toBe(false);
    const takeovers = await Promise.all([claim('2026-12-17T10:05:00.000Z'), claim('2026-12-17T10:05:00.000Z')]);
    expect(takeovers.filter(Boolean)).toHaveLength(1);
    expect(readdirSync(join(dir, 'tickets')).filter((file) => file.startsWith('trial-length.delivery'))).toEqual([
      'trial-length.delivery',
    ]);
    await store.releaseDelivery('trial-length');
  });
});

describe('syncDue', () => {
  it('allows one sync per throttle interval', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'notmycall-'));
    const at = (seconds: number) => new Date(Date.UTC(2026, 11, 17, 10, 0, seconds));
    try {
      expect(await syncDue(dir, at(0), 15_000)).toBe(true);
      expect(await syncDue(dir, at(14), 15_000)).toBe(false);
      expect(await syncDue(dir, at(15), 15_000)).toBe(true);
      expect(await syncDue(dir, at(29), 15_000)).toBe(false);
    } finally {
      removeFolder(dir);
    }
  });

  it('syncs again when the last sync lies in the future, as after the clock was set back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'notmycall-'));
    const at = (hours: number, seconds = 0) => new Date(Date.UTC(2026, 11, 17, hours, 0, seconds));
    try {
      expect(await syncDue(dir, at(12), 15_000)).toBe(true);
      expect(await syncDue(dir, at(11), 15_000)).toBe(true);
      expect(await syncDue(dir, at(11, 14), 15_000)).toBe(false);
    } finally {
      removeFolder(dir);
    }
  });
});
