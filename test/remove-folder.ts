import { rmSync } from 'node:fs';

const LOCKED = ['EPERM', 'EBUSY', 'ENOTEMPTY', 'EACCES'];
const TRIES = 40;
const PAUSE_MS = 100;

/**
 * Deletes a temporary folder. Windows can keep one locked for a moment after a program that used it has exited, and
 * the `maxRetries` of `rmSync` does not wait for that on every version of Node.
 */
export function removeFolder(dir: string): void {
  for (let left = TRIES - 1; ; left--) {
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      if (left === 0 || !LOCKED.includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, PAUSE_MS);
  }
}
