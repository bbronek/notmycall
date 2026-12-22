import { chmodSync } from 'node:fs';

// Windows locks the working directory of a running program. Elsewhere, a folder without write access stands in for that.
const byMode = process.platform !== 'win32';
if (byMode) chmodSync('.', 0o500);
process.stdout.write('held');
setTimeout(() => byMode && chmodSync('.', 0o700), Number(process.argv[2]));
