import { writeFileSync } from 'node:fs';
import { text } from 'node:stream/consumers';

const [heard, response = '{}'] = process.argv.slice(2);
const request = JSON.parse(await text(process.stdin));
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('NOTMYCALL_')));
writeFileSync(heard, JSON.stringify({ request, env }));
process.stdout.write(JSON.stringify({ ok: true, ...JSON.parse(response) }));
