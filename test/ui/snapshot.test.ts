import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Overview } from '../../src/ui/overview.js';
import { readAssets } from '../../src/ui/page.js';
import { HIDDEN, writeSnapshot } from '../../src/ui/snapshot.js';
import { removeFolder } from '../remove-folder.js';

const SLACK_TOKEN = ['xoxb', '1234567890', 'abcdefghijkl'].join('-');

const overview: Overview = {
  repo: 'shop',
  me: 'alex',
  readOnly: false,
  generatedAt: '2027-03-02T12:00:00.000Z',
  people: [{ key: 'alex', name: 'Alex Kim', roles: ['tech-lead'] }],
  questions: [],
  agentAnswers: [],
  decisions: [
    {
      id: '2027-03-01-slack-bot',
      status: 'decided',
      question: `Use the bot token ${SLACK_TOKEN} for alerts?`,
      decision: 'Yes, until </script><script>alert(1)</script> is fixed',
      decidedBy: 'alex',
      via: 'inbox',
      decidedAt: '2027-03-01T09:00:00Z',
    },
  ],
};

describe('the read-only snapshot', () => {
  let dir: string;

  afterEach(() => {
    removeFolder(dir);
  });

  it('writes one page that holds the data, no token and no secret', async () => {
    dir = mkdtempSync(join(tmpdir(), 'notmycall-ui-'));

    const file = await writeSnapshot(join(dir, 'page'), overview, await readAssets());
    const page = readFileSync(file, 'utf8');

    expect(file).toBe([...dir.split(sep), 'page', 'index.html'].join('/'));
    expect(page).toContain('2027-03-01-slack-bot');
    expect(page).toContain(`Use the bot token ${HIDDEN} for alerts?`);
    expect(page).not.toContain(SLACK_TOKEN);
    expect(page).not.toContain('<meta name="notmycall-token"');
    expect(page).not.toContain('</script><script>alert(1)');
    expect(page).toContain('"readOnly":true');
    expect(page).not.toContain('"me":');
    expect(page).toContain('<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src');
    expect(page).toContain('connect-src &#39;none&#39;');
  });
});
