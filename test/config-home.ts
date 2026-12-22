import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import { removeFolder } from './remove-folder.js';

const dir = mkdtempSync(join(tmpdir(), 'notmycall-config-'));
process.env.XDG_CONFIG_HOME = dir;
process.env.APPDATA = dir;

afterAll(() => {
  removeFolder(dir);
});
