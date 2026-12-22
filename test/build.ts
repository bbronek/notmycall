import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { TestProject } from 'vitest/node';
import { removeFolder } from './remove-folder.js';

declare module 'vitest' {
  export interface ProvidedContext {
    packageDir: string;
  }
}

const ROOT = resolve(import.meta.dirname, '..');

/** Builds the package once per run. Under node_modules it finds its dependencies as it does once installed. */
export default function setup(project: TestProject) {
  const cache = join(ROOT, 'node_modules', '.cache');
  mkdirSync(cache, { recursive: true });
  const dir = mkdtempSync(join(cache, 'notmycall-'));
  const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  execFileSync(process.execPath, [tsc, '-p', join(ROOT, 'tsconfig.build.json'), '--outDir', join(dir, 'dist')]);
  copyFileSync(join(ROOT, 'package.json'), join(dir, 'package.json'));
  for (const folder of ['presets', 'ui']) cpSync(join(ROOT, folder), join(dir, folder), { recursive: true });
  project.provide('packageDir', dir);
  return () => removeFolder(dir);
}
