import { renderDecision } from '../../src/decisions.js';
import type { Decision } from '../../src/types.js';
import { commitWithStableHash, type Repo } from './history.js';

const TEAM = `people:
  alex: { name: Alex, email: alex@example.com, role: tech-lead }
  priya: { name: Priya, email: priya@example.com, role: product }

roles:
  product: [scope, ux, copy, pricing]
  tech-lead: [architecture, db-schema, dependencies, security]
`;

const commitAll = (repo: Repo) => commitWithStableHash(repo, 'Alex', '2026-11-20T09:00:00Z', 'Write the specs');

function adr(number: number, title: string, status: string, decision: string): string {
  const sections = [`## Status\n\n${status}`, '## Context\n\nThe shop needs a choice.', `## Decision\n\n${decision}`];
  return `# ${number}. ${title}\n\nDate: 2026-03-0${number}\n\n${sections.join('\n\n')}\n\n## Consequences\n\nOne thing less to run.\n`;
}

/** The start of a spec whose price is missing, on the machine of the person who owns pricing. */
export function familyPlan(repo: Repo): void {
  repo.git('config', 'user.name', 'Priya');
  repo.git('config', 'user.email', 'priya@example.com');
  repo.write('NOTMYCALL.yml', `${TEAM}\ndefault: priya\n\nsources:\n  specs: ["docs/specs/*.md"]\n`);
  repo.write(
    'docs/specs/family-plan.md',
    '# Family plan\n\n## Price\n\nThe plan covers up to five people and is paid once a week.\n\n[NEEDS CLARIFICATION: price per week]\n',
  );
  commitAll(repo);
}

export function documentedShop(repo: Repo): void {
  repo.write('NOTMYCALL.yml', `${TEAM}\ndefault: alex\n\nsources:\n  adrs: ["docs/adr/*.md"]\n  specs: ["docs/specs/**/*.md"]\n`);
  repo.write(
    'docs/adr/0001-run-background-jobs-from-postgres.md',
    adr(1, 'Run background jobs from Postgres', 'Accepted', 'The queue for background jobs is a table in Postgres. We run no message broker.'),
  );
  repo.write('docs/adr/0002-send-invoices-as-pdf.md', adr(2, 'Send invoices as PDF', 'Proposed', 'Each invoice is a PDF file.'));
  repo.write(
    'docs/specs/export.md',
    '# Order export\n\nStaff download the orders of one month as a CSV file.\n\n## Open questions\n\n- Who can export the orders?\n',
  );
  repo.write('docs/specs/invoices.md', '# Invoices\n\n## Numbering\n\nEvery invoice has its own number.\n');
  commitAll(repo);
}

const invoiceNumbers: Decision = {
  id: '2026-11-23-invoice-numbers',
  status: 'decided',
  title: 'invoice numbers',
  question: 'Do invoice numbers start again each year?',
  options: ['Yes, with the year in front', 'No'],
  chosen: 0,
  decision: 'Yes, with the year in front',
  decidedBy: 'alex',
  via: 'inbox',
  origin: 'docs/specs/invoices.md#numbering',
  priority: 'can-wait',
  askedBy: 'claude-code',
  askedAt: '2026-11-23T10:00:00Z',
  decidedAt: '2026-11-23T10:20:00Z',
};

export function answeredInvoices(repo: Repo): void {
  documentedShop(repo);
  repo.write(`decisions/2026/11/${invoiceNumbers.id}.md`, renderDecision(invoiceNumbers));
}
