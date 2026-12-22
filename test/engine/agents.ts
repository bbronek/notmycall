import { AgentInbox } from '../../src/agents/inbox.js';
import { stateDir, TicketStore } from '../../src/state.js';
import type { AgentAnswer, AskRequest } from '../../src/types.js';

export const ASKED = '2027-03-02T10:13:41Z';
export const PRIYA = 'U01PRIYA00';
export const ALEX = 'U02ALEX000';
export const SAM = 'U03SAM0000';

export const ID = '2027-03-02-webhook-retries';

export function peopleAndAgents(cto = '{ name: CTO agent, owner: alex, roles: [tech-lead] }', more = ''): string {
  return `version: 1

people:
  priya: { name: Priya Patel, email: priya@example.com, role: founder, slack: ${PRIYA} }
  alex: { name: Alex Kim, email: alex@example.com, role: tech-lead, slack: ${ALEX} }
  sam: { name: Sam Lee, email: sam@example.com, role: tech-lead, slack: ${SAM} }

agents:
  cto: ${cto}
  release: { owner: alex, roles: [release], run: ["node", "tools/release.mjs"] }

areas:
  - name: billing
    paths: ["app/billing/**"]
    owner: priya

roles:
  founder: [pricing, legal]
  tech-lead: [architecture, dependencies, security]
  release: [versioning]

default: priya

limits:
  people_only: [security]

policies:
  - match: { area: billing }
    people_only: true
${more}`;
}

export const SLACK = `
notify:
  via: slack
  slack:
    channel: C0123456789
`;

export const retries: AskRequest = {
  question: 'Should failed webhooks be retried three or five times?',
  title: 'webhook retries',
  options: ['Three times', 'Five times'],
  recommendation: 1,
  kind: 'architecture',
  paths: ['app/webhooks/retry.rb'],
  askedBy: 'dev-1',
};

export function agentAnswer(at: string, answer: Partial<AgentAnswer> = {}): AgentAnswer {
  return {
    by: 'cto',
    option: 0,
    confidence: 0.85,
    reason: 'ADR 7 caps retries at three, and the provider deduplicates for 24 hours.',
    model: 'example-model-1',
    at,
    ...answer,
  };
}

export async function agentInbox(root: string): Promise<AgentInbox> {
  return new AgentInbox(await stateDir(root));
}

export async function openTickets(root: string) {
  return new TicketStore(await stateDir(root)).list();
}
