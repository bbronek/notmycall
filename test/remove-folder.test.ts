import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeFolder } from './remove-folder.js';

const HOLD = join(import.meta.dirname, 'fixtures', 'hold-folder.mjs');

describe('removeFolder', { timeout: 15_000 }, () => {
  let dir: string;
  let holder: ChildProcess | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'notmycall-'));
    writeFileSync(join(dir, 'file'), '');
  });

  afterEach(() => {
    holder?.kill();
    if (existsSync(dir)) chmodSync(dir, 0o700);
    removeFolder(dir);
  });

  async function hold(ms: number) {
    holder = spawn(process.execPath, [HOLD, String(ms)], { cwd: dir, stdio: ['ignore', 'pipe', 'inherit'] });
    await once(holder.stdout!, 'data');
  }

  it('waits for a program that still holds the folder', async () => {
    await hold(1000);

    removeFolder(dir);

    expect(existsSync(dir)).toBe(false);
  });

  it.skipIf(process.getuid?.() === 0)('throws the last error when the folder stays locked', async () => {
    await hold(60_000);

    expect(() => removeFolder(dir)).toThrow(/EPERM|EBUSY|ENOTEMPTY|EACCES/);
    expect(existsSync(dir)).toBe(true);
  });
});
