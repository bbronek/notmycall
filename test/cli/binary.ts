import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inject } from 'vitest';
import { TOKEN_VARIABLE } from '../../src/transports/slack.js';
import { createRepo } from '../git-repo.js';

const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !name.startsWith('GIT_') && !name.startsWith('NOTMYCALL_') && name !== TOKEN_VARIABLE,
  ),
);

const CTRL_C = pathToFileURL(join(import.meta.dirname, 'ctrl-c.ts')).href;

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** The package that test/build.ts built for this run. */
export function buildPackage() {
  const dir = inject('packageDir');
  const cli = join(dir, 'dist', 'cli.js');
  return {
    cli,
    entry: join(dir, 'dist', 'index.js'),
    run(cwd: string, args: string[], extra: Record<string, string> = {}, node: string[] = [], input = ''): Run {
      const { status, stdout, stderr } = spawnSync(process.execPath, [...node, cli, ...args], {
        cwd,
        env: { ...env, ...extra },
        encoding: 'utf8',
        input,
      });
      return { status, stdout, stderr };
    },
    start(cwd: string, args: string[]) {
      return spawn(process.execPath, [cli, ...args], { cwd, env });
    },
    /** Starts a command that `stop` ends as Ctrl+C would, on Windows too, where a signal from outside only kills. */
    startStoppable(cwd: string, args: string[]) {
      const child = spawn(process.execPath, ['--import', CTRL_C, cli, ...args], {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
      });
      return { child, stop: () => child.send('SIGINT') };
    },
    remove() {},
  };
}

export function cliRepo(config?: string, email = 'alex@example.com') {
  const repo = createRepo();
  repo.git('config', 'user.name', 'Alex');
  repo.git('config', 'user.email', email);
  if (config !== undefined) repo.write('NOTMYCALL.yml', config);
  return { ...repo, root: repo.git('rev-parse', '--show-toplevel').trim() };
}
