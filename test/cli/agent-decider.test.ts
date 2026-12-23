import { afterEach, describe, expect, it } from 'vitest';
import { text } from '../../src/texts.js';
import { peopleAndAgents } from '../engine/agents.js';
import { decisionFile, readDecision } from '../engine/repo.js';
import { buildPackage, cliRepo } from './binary.js';

const REASON = 'ADR 7 caps retries at three, and the provider deduplicates for 24 hours.';

const retries = [
  'ask',
  'Should failed webhooks be retried three or five times?',
  '--title',
  'webhook retries',
  '--option',
  'Three times',
  '--option',
  'Five times',
  '--recommend',
  '1',
  '--kind',
  'architecture',
  '--path',
  'app/webhooks/retry.rb',
];

describe('notmycall inbox and answer for an agent decider', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args, { NOTMYCALL_AGENT: 'dev-1' });

  function asked(cto?: string): string {
    repo = cliRepo(peopleAndAgents(cto));
    notmycall(...retries);
    const { questions } = JSON.parse(notmycall('inbox', '--agent', 'cto', '--json').stdout);
    return questions[0].ticket.id;
  }

  const confident = (id: string, ...more: string[]) =>
    notmycall('answer', id, '1', '--agent', 'cto', '--confidence', '0.85', '--reason', REASON, ...more);

  it('refuses a question from a command that is itself answering as an agent decider', () => {
    repo = cliRepo(peopleAndAgents());

    const { status, stderr } = binary.run(repo.root, retries, { NOTMYCALL_AGENT: 'cto', NOTMYCALL_DEPTH: '1' });

    expect(status).toBe(1);
    expect(stderr).toBe(`${text('ask.loop_depth', { depth: 1 })}\n${text('next.refused_loop')}\n`);
  });

  it('lists the questions routed to an agent decider in the decide request shape', () => {
    const id = asked();

    const { status, stdout } = notmycall('inbox', '--agent', 'cto', '--json');

    expect(status).toBe(0);
    const { questions, next } = JSON.parse(stdout);
    expect(questions).toEqual([
      {
        v: 1,
        op: 'decide',
        ticket: {
          id,
          title: 'webhook retries',
          question: 'Should failed webhooks be retried three or five times?',
          options: ['Three times', 'Five times'],
          recommendation: 1,
          kind: 'architecture',
          paths: ['app/webhooks/retry.rb'],
          priority: 'can-wait',
        },
        route: { decider: 'cto', because: expect.any(String) },
        sources: [],
        asked_by: 'dev-1',
        asked_at: expect.any(String),
        answer_by: expect.any(String),
      },
    ]);
    const { asked_at: at, answer_by: by } = questions[0];
    expect(Date.parse(by) - Date.parse(at)).toBe(10 * 60 * 1000);
    expect(next).toBe(text('cli.agent_next', { bin: 'notmycall', agent: 'cto' }));
  });

  it('lists with each question what the ADRs say about it', () => {
    repo = cliRepo(`${peopleAndAgents()}\nsources:\n  adrs: [docs/adr/*.md]\n`);
    repo.write('docs/adr/7.md', '# 7. Retry failed webhooks\n\n## Status\n\nAccepted\n\n## Decision\n\nWe retry three times.\n');
    notmycall(...retries, '--confirm-new');

    const { questions } = JSON.parse(notmycall('inbox', '--agent', 'cto', '--json').stdout);

    expect(questions[0].sources).toMatchObject([{ source: 'adr', file: 'docs/adr/7.md', line: 7 }]);
  });

  it("records an agent decider's answer for its owner to confirm", () => {
    const id = asked();

    const { status, stdout } = confident(id, '--model', 'example-model-1');

    expect(status).toBe(0);
    expect(stdout).toBe(`Recorded ${decisionFile(id)}   waiting for alex to confirm\n`);
    expect(readDecision(repo.root, id)).toMatchObject({
      status: 'assumed',
      decidedBy: 'cto',
      accountable: 'alex',
      awaiting: 'alex',
      via: 'agent-decider',
      assumedBy: 'cto',
      reason: REASON,
      confidence: 0.85,
      model: 'example-model-1',
    });
    expect(notmycall('inbox', '--agent', 'cto').stdout).toBe('No questions waiting.\n');
  });

  it('hands the question to the owner when the agent decider escalates', () => {
    const id = asked();

    const { status, stdout } = notmycall(
      'answer',
      id,
      '--agent',
      'cto',
      '--escalate',
      '--confidence',
      '0.3',
      '--reason',
      'This depends on the billing contract.',
    );

    expect({ status, stdout }).toEqual({ status: 0, stdout: `${id} went to alex, who answers it now.\n` });
    expect(notmycall('inbox', '--as', 'alex').stdout).toContain(id);
  });

  it.each([
    ['an option out of range', ['answer', '3'], text('agent.option', { option: 3, max: 2 })],
    ['a confidence out of range', ['confidence', '1.5'], text('agent.confidence')],
    ['no reason', ['reason', ''], text('agent.reason_missing')],
  ])('refuses an answer with %s and records nothing', (_, [field, value], message) => {
    const id = asked();
    const given = { answer: '1', confidence: '0.85', reason: REASON, [field!]: value };

    const { status, stderr } = notmycall(
      'answer',
      id,
      given.answer,
      '--agent',
      'cto',
      '--confidence',
      given.confidence,
      '--reason',
      given.reason,
    );

    expect(status).toBe(1);
    expect(stderr).toContain(message);
    expect(readDecision(repo.root, id)?.assumedBy).toBeUndefined();
    expect(confident(id).status).toBe(0);
  });

  it('refuses --agent with a key that is not an agent decider', () => {
    asked();

    const { status, stderr } = notmycall('inbox', '--agent', 'alex');

    expect(status).toBe(1);
    expect(stderr).toContain(text('cli.agent_unknown', { agent: 'alex', agents: 'cto, release' }));
  });

  it('refuses --as with an agent key', () => {
    const id = asked();

    for (const args of [
      ['inbox', '--as', 'cto'],
      ['answer', id, '1', '--as', 'cto'],
    ]) {
      const { status, stderr } = notmycall(...args);

      expect(status).toBe(2);
      expect(stderr).toContain(text('cli.as_agent', { agent: 'cto' }));
    }
    expect(readDecision(repo.root, id)?.assumedBy).toBeUndefined();
  });

  it('refuses the options of an agent decider without --agent', () => {
    const id = asked();

    const { status, stderr } = notmycall('answer', id, '1', '--reason', REASON);

    expect(status).toBe(2);
    expect(stderr).toContain(text('cli.agent_only', { option: '--reason' }));
  });
});
