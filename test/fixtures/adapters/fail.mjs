import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { text } from 'node:stream/consumers';

const how = process.argv[2];

if (how === 'unread') {
  process.stdout.write('{ "ok": true, "hits": [] }');
  process.exit(0);
}

await text(process.stdin);
process.stderr.write(`fail.mjs ${how}\n`);

switch (how) {
  case 'exit':
    process.exit(3);
  case 'hang':
    setInterval(() => {}, 1000);
    break;
  case 'flood':
    process.stdout.write('x'.repeat(2 * 1024 * 1024));
    break;
  case 'flood-with-child': {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    writeFileSync('pids', JSON.stringify([process.pid, child.pid]));
    process.stdout.write('x'.repeat(2 * 1024 * 1024));
    break;
  }
  case 'crlf':
    process.stdout.write('\uFEFF{ "ok": true, "hits": [] }\r\n');
    break;
  case 'refuse':
    process.stdout.write(JSON.stringify({ ok: false, error: 'The model quota is used up.', retry: true }));
    break;
  case 'refuse-silently':
    process.stdout.write(JSON.stringify({ ok: false }));
    break;
  default:
    process.stdout.write(how);
}
