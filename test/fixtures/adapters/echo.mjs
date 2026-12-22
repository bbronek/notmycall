import { text } from 'node:stream/consumers';

const request = JSON.parse(await text(process.stdin));
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('NOTMYCALL_')));
process.stdout.write(JSON.stringify({ ok: true, request, argv: process.argv.slice(2), env, names: Object.keys(process.env), cwd: process.cwd() }));
