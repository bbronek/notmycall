import { join } from 'node:path';
import { TOKEN_VARIABLE } from '../../src/transports/slack.js';
import { createRepo } from '../git-repo.js';

const ENTRY = join(import.meta.dirname, 'serve.ts');

export function serverProcess(cwd: string, env: Record<string, string> = {}, args: string[] = []) {
  return {
    command: process.execPath,
    args: ['--disable-warning=ExperimentalWarning', ENTRY, ...args],
    cwd,
    env: { ...env, [TOKEN_VARIABLE]: '' },
  };
}

export function serverRepo(config: string) {
  const repo = createRepo();
  repo.write('NOTMYCALL.yml', config);
  return { ...repo, root: repo.git('rev-parse', '--show-toplevel').trim() };
}

export function resultOf(call: Record<string, unknown>): Record<string, unknown> {
  const [block] = call.content as Array<{ type: string; text: string }>;
  return JSON.parse(block!.text) as Record<string, unknown>;
}
