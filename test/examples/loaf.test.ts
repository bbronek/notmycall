import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildPackage } from '../cli/binary.js';
import { removeFolder } from '../remove-folder.js';

const EXAMPLE = resolve(import.meta.dirname, '..', '..', 'examples', 'loaf');
const HOLD = resolve(import.meta.dirname, '..', 'fixtures', 'hold-folder.mjs');
const HOSTILE_GIT_CONFIG = '[commit]\n\tgpgsign = true\n[core]\n\thooksPath = /nowhere\n[user]\n\tname = Reader\n';

describe('the loaf example', { timeout: 60_000 }, () => {
  const { cli } = buildPackage();
  let home: string;
  let temporary: string;

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'notmycall-home-')));
    temporary = realpathSync(mkdtempSync(join(tmpdir(), 'notmycall-tmp-')));
    writeFileSync(join(home, '.gitconfig'), HOSTILE_GIT_CONFIG);
  });

  afterEach(() => {
    removeFolder(home);
    removeFolder(temporary);
  });

  function play(answer: string, command = cli) {
    const env = { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: temporary, TEMP: temporary, TMP: temporary };
    const run = spawnSync(process.execPath, [join(EXAMPLE, 'run.mjs'), command], { env, input: answer, encoding: 'utf8' });
    return { ...run, stdout: run.stdout.replaceAll('\r\n', '\n') };
  }

  it('plays a question, the answer you give and why with one command', () => {
    const { status, stdout, stderr } = play('1\n');

    expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
    expect(stdout).toContain('are samples');
    expect(stdout).toContain('Asked sam: ');
    const answers = [...stdout.matchAll(/^A: (.+)$/gm)].map(([, answer]) => answer);
    expect(answers).toEqual(['The customer', 'No, the flour is used']);
  });

  it('gives an answer in your own words to the next agent, and picks one when nobody types', () => {
    expect(play('We split it\n').stdout).toContain('\nA: We split it\n');
    expect(play('').stdout).toContain('\nA: We do, with a new loaf\n');
  });

  it('writes nothing to the home folder, and cleans up its own temporary one', () => {
    expect(play('2\n').status).toBe(0);

    expect(readdirSync(home)).toEqual(['.gitconfig']);
    expect(readFileSync(join(home, '.gitconfig'), 'utf8')).toBe(HOSTILE_GIT_CONFIG);
    expect(readdirSync(temporary)).toEqual([]);
  });

  describe('when the last command leaves the temporary folder locked', () => {
    function locking(ms: number) {
      const command = join(home, 'cli.mjs');
      writeFileSync(
        command,
        `import { spawn } from 'node:child_process';
import { chmodSync, writeFileSync } from 'node:fs';
if (process.argv[2] === 'why') process.on('exit', () => {
  if (process.platform !== 'win32') chmodSync('.', 0o500);
  const options = { detached: true, stdio: 'ignore', windowsHide: true };
  const holder = spawn(process.execPath, [${JSON.stringify(HOLD)}, '${ms}'], options);
  writeFileSync(${JSON.stringify(join(home, 'holder'))}, String(holder.pid));
});
await import(${JSON.stringify(pathToFileURL(cli).href)});
`,
      );
      return command;
    }

    it('waits until it can delete it', () => {
      const { status, stdout, stderr } = play('1\n', locking(1000));

      expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
      expect(stdout).toContain('and the temporary folder is deleted.');
      expect(readdirSync(temporary)).toEqual([]);
    });

    it.skipIf(process.getuid?.() === 0)('names the folder when it cannot delete it', () => {
      const { status, stdout, stderr } = play('1\n', locking(60_000));
      process.kill(Number(readFileSync(join(home, 'holder'), 'utf8')));

      expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
      const [folder] = readdirSync(temporary);
      expect(stdout).toContain(`could not be deleted: ${join(temporary, folder!)}\n`);
      expect(stdout).not.toContain('folder is deleted');
      for (const name of readdirSync(join(temporary, folder!))) chmodSync(join(temporary, folder!, name), 0o700);
    });
  });

  it('says what to run when the package is not built', () => {
    const missing = join(temporary, 'cli.js');
    const { status, stderr } = spawnSync(process.execPath, [join(EXAMPLE, 'run.mjs'), missing], { encoding: 'utf8' });

    expect(status).toBe(1);
    expect(stderr).toContain('npm run demo');
  });
});
