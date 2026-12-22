import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { removeFolder } from './remove-folder.js';

const SCRIPTS = resolve(import.meta.dirname, '..', 'scripts');

// Git exports GIT_DIR and GIT_INDEX_FILE to hooks and rebase --exec; inherited, they would point the commands
// run in the temporary repository at the repository under test.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));

export function createRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'notmycall-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' });
  git('init', '--quiet');
  return {
    git,
    commit(message: string) {
      git('add', '--all');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '--allow-empty', '--message', message);
    },
    write(file: string, content: string) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), content);
    },
    run(script: string, ...args: string[]) {
      return spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { cwd: dir, env, encoding: 'utf8' });
    },
    remove() {
      removeFolder(dir);
    },
  };
}
