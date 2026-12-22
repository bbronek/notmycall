import { afterEach, describe, expect, it } from 'vitest';
import { peopleAndAgents } from '../engine/agents.js';
import { buildPackage, cliRepo } from './binary.js';

const REASON = 'ADR 7 caps retries at three, and the provider deduplicates for 24 hours.';

function question(title: string): string[] {
  return [
    'ask',
    `Should ${title} be retried three or five times?`,
    '--title',
    title,
    '--option',
    'Three times',
    '--option',
    'Five times',
    '--recommend',
    '1',
    '--kind',
    'architecture',
    '--confirm-new',
  ];
}

describe('notmycall inbox --review', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args, { NOTMYCALL_AGENT: 'dev-1' });

  function answered(title: string): string {
    notmycall(...question(title));
    const { questions } = JSON.parse(notmycall('inbox', '--agent', 'cto', '--json').stdout);
    const { id } = questions[0].ticket;
    notmycall('answer', id, '1', '--agent', 'cto', '--confidence', '0.85', '--reason', REASON);
    return id;
  }

  it('shows the owner what their agents answered since the last look, newest first', () => {
    repo = cliRepo(peopleAndAgents());
    const first = answered('webhook retries');
    const second = answered('email retries');

    const { status, stdout } = notmycall('inbox', '--review', '--as', 'alex');

    expect(status).toBe(0);
    const lines = stdout.split('\n');
    expect(lines[0]).toBe('Answers from your agents: 2');
    expect(lines[2]).toMatch(new RegExp(`^${second}   cto   \\d{4}-\\d{2}-\\d{2}   waiting for you to confirm$`));
    expect(lines[3]).toBe('Q: Should email retries be retried three or five times?');
    expect(lines[4]).toBe('A: Three times');
    expect(lines[5]).toBe(`Reason from cto, confidence 0.85: ${REASON}`);
    expect(lines[7]).toMatch(new RegExp(`^${first}   cto   `));

    const again = notmycall('inbox', '--review', '--as', 'alex', '--json');
    expect(JSON.parse(again.stdout)).toMatchObject({ status: 'review', since: expect.any(String), answers: [] });
  });
});
