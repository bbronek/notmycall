import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import { buildPackage, cliRepo } from './binary.js';

const CONFIG = `version: 1
people:
  priya: { name: Priya Patel, email: priya@example.com, role: product }
  alex: { name: Alex Kim, email: alex@example.com, role: tech-lead }
agents:
  cto: { owner: alex, roles: [tech-lead] }
roles:
  product: [scope]
  tech-lead: [architecture]
default: priya
`;

describe('notmycall ui', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  it('serves the page at the link it prints until it is stopped', async () => {
    repo = cliRepo(CONFIG);
    const { child, stop } = binary.startStoppable(repo.root, ['ui']);
    let printed = '';
    child.stdout!.setEncoding('utf8');
    await new Promise<void>((resolve) => {
      child.stdout!.on('data', (chunk: string) => {
        printed += chunk;
        if (printed.includes('Ctrl+C')) resolve();
      });
    });

    const url = /http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/.exec(printed)![0];
    const first = await fetch(url, { redirect: 'manual' });
    const cookie = first.headers.get('set-cookie')!.split(';')[0]!;
    const page = await fetch(new URL('/', url), { headers: { cookie } });
    const html = await page.text();
    stop();
    const [code] = await once(child, 'exit');

    expect(printed).toBe(`${text('cli.ui_serving', { url })}\n${text('cli.ui_acting', { person: 'alex' })}\n`);
    expect(page.status).toBe(200);
    expect(html).toContain('"me":"alex"');
    expect(code).toBe(0);
  });

  it('refuses to act as an agent decider', () => {
    repo = cliRepo(CONFIG);

    const { status, stderr } = binary.run(repo.root, ['ui', '--as', 'cto']);

    expect(status).toBe(2);
    expect(stderr).toContain(text('cli.as_agent', { agent: 'cto' }));
  });

  it('writes a read-only snapshot with --static and starts no server', () => {
    repo = cliRepo(CONFIG);

    const { status, stdout } = binary.run(repo.root, ['ui', '--static', 'page']);

    expect(status).toBe(0);
    expect(stdout).toBe(`${text('cli.ui_static_done', { file: 'page/index.html' })}\n`);
    expect(readFileSync(join(repo.root, 'page', 'index.html'), 'utf8')).toContain('"readOnly":true');
  });
});
