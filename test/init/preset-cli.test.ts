import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PRESETS } from '../../src/init.js';
import { text } from '../../src/texts.js';
import { buildPackage, cliRepo } from '../cli/binary.js';

describe('notmycall init --preset', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args);

  it('starts the config from a preset that validates, and says how to replace it once it exists', () => {
    repo = cliRepo();
    const config = join(repo.root, 'NOTMYCALL.yml');

    const created = notmycall('init', '--preset', 'ai-company');
    expect(created.status).toBe(0);
    expect(created.stdout.split('\n')[0]).toBe('Created NOTMYCALL.yml');
    expect(readFileSync(config, 'utf8')).toBe(readFileSync(join(PRESETS, 'ai-company.yml'), 'utf8'));
    expect(notmycall('validate').status).toBe(0);

    const kept = notmycall('init', '--preset', 'hybrid-team');
    const hint = text('cli.init_preset_kept', { file: 'NOTMYCALL.yml', preset: 'hybrid-team' });
    expect(kept.stdout).toContain(`Kept decisions/README.md\n${hint}\n`);
    expect(readFileSync(config, 'utf8')).toBe(readFileSync(join(PRESETS, 'ai-company.yml'), 'utf8'));
  });
});
