import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, vi } from 'vitest';
import { parseDecision } from '../../src/decisions.js';
import { Engine } from '../../src/engine.js';
import type { SlackApi } from '../../src/transports/slack.js';
import { createRepo } from '../git-repo.js';

// Git exports GIT_DIR to hooks and rebase --exec; inherited, it would point the engine's git calls in the temporary
// repositories at the repository under test.
export function isolateFromGit(): void {
  beforeAll(() => {
    for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) vi.stubEnv(name, undefined);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });
}

interface FakeClock {
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  slept: number[];
}

export function fakeClock(start: string, during?: (elapsed: number) => Promise<void>): FakeClock {
  const slept: number[] = [];
  const elapsed = () => slept.reduce((sum, ms) => sum + ms, 0);
  return {
    now: () => new Date(Date.parse(start) + elapsed()),
    sleep: async (ms) => {
      slept.push(ms);
      await during?.(elapsed());
    },
    slept,
  };
}

export function engineRepo(config?: string) {
  const repo = createRepo();
  repo.git('config', 'user.name', 'Priya Patel');
  if (config !== undefined) repo.write('NOTMYCALL.yml', config);
  const root = repo.git('rev-parse', '--show-toplevel').trim();
  return {
    ...repo,
    root,
    engine: (clock: FakeClock, cwd = root, slack?: SlackApi) =>
      new Engine({ cwd, now: clock.now, sleep: clock.sleep, slack: slack && (async () => slack) }),
  };
}

export const decisionFile = (id: string) => `decisions/${id.slice(0, 4)}/${id.slice(5, 7)}/${id}.md`;

export function readDecision(root: string, id: string) {
  const file = decisionFile(id);
  return parseDecision(readFileSync(join(root, file), 'utf8'), file, new Date(0));
}
