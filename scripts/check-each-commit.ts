import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Git exports GIT_DIR and GIT_INDEX_FILE to hooks and rebase --exec; inherited, they would point the commands
// run inside the clone back at the outer repository.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));

const git = (args: string[], cwd?: string) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

const npm = (args: string[], cwd: string) =>
  spawnSync('npm', args, { cwd, env, stdio: 'inherit', shell: process.platform === 'win32' }).status === 0;

function lastTag(): string | undefined {
  const describe = spawnSync('git', ['describe', '--tags', '--abbrev=0'], { env, encoding: 'utf8' });
  return describe.status === 0 ? describe.stdout.trim() : undefined;
}

const base = process.argv[2] ?? lastTag();
const commits = git(['rev-list', '--reverse', base ? `${base}..HEAD` : 'HEAD']).split('\n').filter(Boolean);
const dir = mkdtempSync(join(tmpdir(), 'notmycall-commits-'));
const failed: string[] = [];
let skipped = 0;

try {
  git(['clone', '--quiet', '--no-checkout', git(['rev-parse', '--show-toplevel']), dir]);
  let installed: string | undefined;
  for (const sha of commits) {
    git(['checkout', '--quiet', '--detach', sha], dir);
    const commit = git(['log', '-1', '--format=%h %s'], dir);
    console.log(`\n${commit}`);
    if (!existsSync(join(dir, 'package.json'))) {
      skipped += 1;
      continue;
    }
    const lockfile = join(dir, 'package-lock.json');
    const lock = existsSync(lockfile) ? readFileSync(lockfile, 'utf8') : undefined;
    if (lock !== undefined && lock !== installed) {
      if (!npm(['ci'], dir)) {
        failed.push(commit);
        continue;
      }
      installed = lock;
    }
    if (!npm(['run', 'typecheck'], dir) || !npm(['test'], dir)) failed.push(commit);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const checked = commits.length - skipped;
if (skipped > 0) console.log(`\nSkipped ${skipped} ${skipped === 1 ? 'commit' : 'commits'} without a package.json.`);
if (failed.length > 0) {
  console.error(`\nTypecheck or tests fail on ${failed.length} of ${checked} commits:`);
  for (const commit of failed) console.error(`  ${commit}`);
  process.exitCode = 1;
} else {
  console.log(`\nTypecheck and tests pass on every commit (${checked}).`);
}
