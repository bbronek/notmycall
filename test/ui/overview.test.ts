import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/config.js';
import type { Decision, Ticket } from '../../src/types.js';
import { buildOverview } from '../../src/ui/overview.js';

const config = parseConfig(`version: 1
people:
  priya: { name: Priya Patel, role: product }
  alex: { name: Alex Kim, role: tech-lead }
  sam: { name: Sam Lee, role: tech-lead }
roles:
  product: [scope]
  tech-lead: [architecture]
default: priya
`);

function ticket(id: string, more: Partial<Ticket> = {}): Ticket {
  return {
    id,
    question: `Question ${id}?`,
    priority: 'can-wait',
    decider: 'priya',
    because: 'product decides scope',
    askedAt: '2027-03-02T10:00:00Z',
    transport: 'local',
    ref: { channel: 'C0123456789', ts: '1.2' },
    ...more,
  };
}

function decision(id: string, more: Partial<Decision> = {}): Decision {
  return {
    id,
    status: 'decided',
    question: `Question ${id}?`,
    decision: 'Yes',
    decidedBy: 'priya',
    via: 'inbox',
    decidedAt: '2027-03-01T09:00:00Z',
    ...more,
  };
}

const overview = (tickets: Ticket[], decisions: Decision[], me?: string) =>
  buildOverview({
    repo: 'shop',
    config,
    tickets,
    decisions,
    me,
    readOnly: me === undefined,
    now: new Date('2027-03-02T12:00:00Z'),
  });

describe('the overview of the local page', () => {
  it('lists the questions the viewer may answer first, then by priority and age', () => {
    const tickets = [
      ticket('2027-03-02-a', { askedAt: '2027-03-02T09:00:00Z' }),
      ticket('2027-03-02-b', { priority: 'urgent' }),
      ticket('2027-03-02-c', { decider: 'alex', priority: 'fyi' }),
      ticket('2027-03-02-d', { decider: 'alex' }),
    ];

    const { questions } = overview(tickets, [], 'alex');

    expect(questions.map(({ id, mine }) => [id, mine])).toEqual([
      ['2027-03-02-d', true],
      ['2027-03-02-c', true],
      ['2027-03-02-b', false],
      ['2027-03-02-a', false],
    ]);
  });

  it('keeps transport references out of what the page receives', () => {
    const [question] = overview([ticket('2027-03-02-a')], []).questions;

    expect(question).not.toHaveProperty('ref');
    expect(question).not.toHaveProperty('transport');
  });

  it('shows an agent answer that waits for its owner apart from the open questions', () => {
    const waiting = decision('2027-03-02-retries', {
      status: 'assumed',
      decidedBy: 'cto',
      assumedBy: 'cto',
      accountable: 'alex',
      awaiting: 'alex',
      via: 'agent-decider',
      reason: 'The provider deduplicates.',
      confidence: 0.85,
      decidedAt: '2027-03-02T10:14:03Z',
    });

    const shown = overview([ticket('2027-03-02-retries', { decider: 'alex' })], [waiting], 'alex');

    expect(shown.agentAnswers.map(({ id }) => id)).toEqual(['2027-03-02-retries']);
    expect(shown.questions).toEqual([]);
    expect(shown.decisions.map(({ id }) => id)).toEqual(['2027-03-02-retries']);
  });

  it('lists the decisions newest first, and acts as nobody when it only shows', () => {
    const shown = overview(
      [],
      [decision('2027-01-05-old', { decidedAt: '2027-01-05T09:00:00Z' }), decision('2027-02-01-new')],
    );

    expect(shown.decisions.map(({ id }) => id)).toEqual(['2027-02-01-new', '2027-01-05-old']);
    expect(shown).toMatchObject({ repo: 'shop', readOnly: true, generatedAt: '2027-03-02T12:00:00.000Z' });
    expect(shown.me).toBeUndefined();
    expect(shown.people.map(({ key }) => key)).toEqual(['priya', 'alex', 'sam']);
  });
});
