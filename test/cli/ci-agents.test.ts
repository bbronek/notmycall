import { afterEach, describe, expect, it } from 'vitest';
import { renderDecision } from '../../src/decisions.js';
import { text } from '../../src/texts.js';
import type { Decision } from '../../src/types.js';
import { peopleAndAgents } from '../engine/agents.js';
import { decision } from '../history/decision.js';
import { buildPackage, cliRepo } from './binary.js';

const agentFields: Partial<Decision> = {
  accountable: 'alex',
  assumedBy: 'cto',
  reason: 'ADR 7 caps retries at three.',
  confidence: 0.85,
  options: ['Three times', 'Five times'],
  assumed: 0,
};
const webhookRetries = decision('2027-03-02-webhook-retries', {
  ...agentFields,
  status: 'assumed',
  question: 'Should failed webhooks be retried three or five times?',
  decision: 'Three times',
  decidedBy: 'cto',
  via: 'agent-decider',
  awaiting: 'alex',
});
const confirmed: Decision = {
  ...webhookRetries,
  status: 'decided',
  decidedBy: 'alex',
  via: 'inbox',
  awaiting: undefined,
};

describe('notmycall ci with agent deciders', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args);

  function branched(...written: Decision[]) {
    repo = cliRepo(peopleAndAgents(), 'priya@example.com');
    repo.commit('Start');
    repo.git('branch', '--move', 'main');
    repo.git('checkout', '--quiet', '-b', 'webhooks');
    for (const each of written) repo.write(`decisions/2027/03/${each.id}.md`, renderDecision(each));
    repo.commit('Retry webhooks');
  }

  it('fails --strict while an agent answer awaits its owner, and passes once the owner confirms it', () => {
    branched(webhookRetries);

    expect(notmycall('ci', '--base', 'main', '--strict').status).toBe(1);

    repo.write(`decisions/2027/03/${confirmed.id}.md`, renderDecision(confirmed));
    repo.commit('Confirm webhook retries');

    const { status, stdout } = notmycall('ci', '--base', 'main', '--strict');
    expect(status).toBe(0);
    expect(stdout).toContain(text('cli.ci_agent_confirmed', { agent: 'cto', person: 'alex' }));
  });
});
