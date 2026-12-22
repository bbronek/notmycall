import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { createLoaf } from './project.mjs';

const cli = process.argv[2] ?? fileURLToPath(new URL('../../dist/cli.js', import.meta.url));
if (!existsSync(cli)) {
  console.error('notmycall is not built yet. In the clone, run npm ci, then npm run demo.');
  process.exit(1);
}

const dir = mkdtempSync(join(tmpdir(), 'loaf-'));
process.on('exit', deleteFolder);
process.on('SIGINT', () => process.exit(130));

// Windows can keep the folder locked for a moment after a command that ran in it has exited.
function deleteFolder() {
  for (let left = 39; ; left--) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return true;
    } catch (error) {
      if (left === 0 || !['EPERM', 'EBUSY', 'ENOTEMPTY', 'EACCES'].includes(error.code)) return false;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}

const { repo, env } = createLoaf(dir);

function notmycall(...args) {
  const shown = args.map((arg) => (/^[\w./-]+$/.test(arg) ? arg : JSON.stringify(arg)));
  console.log(`\n$ notmycall ${shown.join(' ')}`);
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { cwd: repo, env, encoding: 'utf8' });
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  if (status !== 0) process.exit(1);
  return stdout;
}

async function typed(question) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const closed = new Promise((resolve) => terminal.once('close', () => resolve('')));
  const line = await Promise.race([terminal.question(question), closed]);
  terminal.close();
  return line.replace(/^[\s-]+/, '').trim();
}

console.log(`Loaf sells bread by subscription. It is made up: its people and code are samples.
Everything runs in a temporary folder. Your own repos and git config are never read.

1. The ticket does not say who pays for a second delivery. The agent asks the owner, and works on while it waits.`);
const asked = notmycall(
  'ask',
  'Who pays when nobody is home for the delivery?',
  '--title',
  'Nobody home',
  '--option',
  'The customer',
  '--option',
  'We do, with a new loaf',
  '--recommend',
  '1',
  '--path',
  'src/delivery',
);
const [id] = /\d{4}-\d\d-\d\d-nobody-home/.exec(asked);

const answer = (await typed('\n2. You are Sam. Type 1, 2 or your own words, then Enter: ')) || '2';
notmycall('answer', id, answer, '--as', 'sam');

console.log('\n3. Another agent asks the same thing in other words. It gets your answer, and nobody is asked again.');
notmycall('ask', 'Do we charge again when nobody was home?', '--path', 'src/delivery');

console.log('\n4. Months later someone reads src/refunds/policy.ts. Why is there no refund for a loaf that is baking?');
notmycall('why', 'src/refunds/policy.ts');

process.off('exit', deleteFolder);
const end = deleteFolder()
  ? 'That is all of it, and the temporary folder is deleted.'
  : `The temporary folder is still there, because it could not be deleted: ${dir}\n\nThat is all of it.`;
console.log(`\n${end} README.md has the prompt that sets it up in your repo.`);
