import { execFileSync } from 'node:child_process';
import { renderDecision } from '../../src/decisions.js';
import type { Decision } from '../../src/types.js';

export interface Repo {
  root: string;
  git(...args: string[]): string;
  write(file: string, content: string): void;
}

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));

const guestCheckout: Decision = {
  id: '2026-11-17-guest-checkout',
  status: 'decided',
  title: 'guest checkout',
  question: 'Should guests be able to check out without an account?',
  options: ['Yes, email only', 'No, account required'],
  chosen: 1,
  assumed: 0,
  overturned: true,
  followUp: 'done',
  decision: 'No, account required',
  decidedBy: 'priya',
  via: 'inbox',
  paths: ['app/checkout'],
  priority: 'can-wait',
  askedBy: 'claude-code',
  askedAt: '2026-11-17T09:12:03Z',
  decidedAt: '2026-11-17T11:40:27Z',
};

const receiptEmail: Decision = {
  id: '2026-11-20-receipt-email',
  status: 'assumed',
  title: 'receipt email',
  question: 'Do we email a receipt after checkout?',
  options: ['Yes, from the shop address', 'No receipt'],
  assumed: 0,
  decision: 'Yes, from the shop address',
  decidedBy: 'agent',
  via: 'agent',
  awaiting: 'priya',
  priority: 'can-wait',
  askedBy: 'codex',
  askedAt: '2026-11-20T15:18:40Z',
  decidedAt: '2026-11-20T15:18:40Z',
};

const receiptSender: Decision = {
  id: '2026-11-23-receipt-sender',
  status: 'decided',
  title: 'receipt sender',
  question: 'Which address sends the receipt after checkout?',
  options: ['The shop address', 'Billing, with a reply-to for support'],
  chosen: 1,
  decision: 'Billing, with a reply-to for support',
  decidedBy: 'priya',
  via: 'inbox',
  supersedes: receiptEmail.id,
  priority: 'can-wait',
  askedBy: 'codex',
  askedAt: '2026-11-23T09:30:00Z',
  decidedAt: '2026-11-23T13:52:10Z',
};

const asked = ({ id, askedAt, askedBy }: Decision, deliveredAt: string) => [
  { at: askedAt, event: 'ask', id, priority: 'can-wait', asked_by: askedBy },
  { at: askedAt, event: 'assumed', id, priority: 'can-wait', asked_by: askedBy },
  { at: deliveredAt, event: 'delivered', id, priority: 'can-wait', asked_by: askedBy },
];

const events = [
  ...asked(guestCheckout, '2026-11-17T09:12:04Z'),
  { at: '2026-11-17T11:40:27Z', event: 'answered', id: guestCheckout.id },
  ...asked(receiptEmail, '2026-11-20T15:18:41Z'),
  { at: '2026-11-21T10:02:00Z', event: 'find', id: guestCheckout.id, asked_by: 'codex' },
  { at: '2026-11-23T16:45:00Z', event: 'guard_hit', id: guestCheckout.id, asked_by: 'claude-code' },
];

export function commitWithStableHash(repo: Repo, author: string, at: string, message: string): void {
  repo.git('add', '--all');
  const identity = ['-c', `user.name=${author}`, '-c', `user.email=${author.toLowerCase()}@example.com`];
  const unsigned = ['-c', 'commit.gpgsign=false'];
  execFileSync('git', [...identity, ...unsigned, 'commit', '--quiet', '--message', message], {
    cwd: repo.root,
    env: { ...env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
  });
}

export function checkoutHistory(repo: Repo): void {
  repo.write('app/checkout/cart.rb', 'class Cart\n  ACCOUNT_REQUIRED = true\nend\n');
  repo.write(`decisions/2026/11/${guestCheckout.id}.md`, renderDecision(guestCheckout));
  commitWithStableHash(repo, 'Priya', '2026-11-17T11:45:00Z', 'Require an account at checkout');
  repo.write('app/checkout/receipt.rb', 'class Receipt\nend\n');
  repo.write(`decisions/2026/11/${receiptEmail.id}.md`, renderDecision(receiptEmail));
  commitWithStableHash(repo, 'Alex', '2026-11-20T15:25:00Z', 'Email a receipt after checkout');
  repo.write('.git/notmycall/events.jsonl', events.map((event) => `${JSON.stringify(event)}\n`).join(''));
}

export function releaseHistory(repo: Repo): void {
  checkoutHistory(repo);
  repo.git('tag', 'v0.1');
  const replaced: Decision = { ...receiptEmail, status: 'superseded', supersededBy: receiptSender.id };
  repo.write(`decisions/2026/11/${receiptEmail.id}.md`, renderDecision(replaced));
  repo.write(`decisions/2026/11/${receiptSender.id}.md`, renderDecision(receiptSender));
  commitWithStableHash(repo, 'Priya', '2026-11-23T14:00:00Z', 'Send receipts from billing');
}

const refundWindow: Decision = {
  id: '2026-11-23-refund-window',
  status: 'assumed',
  title: 'refund window',
  question: 'How long can a customer ask for a refund?',
  options: ['14 days', '30 days'],
  assumed: 0,
  decision: '14 days',
  decidedBy: 'agent',
  via: 'agent',
  awaiting: 'alex',
  paths: ['app/refunds'],
  priority: 'can-wait',
  askedBy: 'codex',
  askedAt: '2026-11-23T14:03:12Z',
  decidedAt: '2026-11-23T14:03:12Z',
};

export function refundBranch(repo: Repo): void {
  repo.write('app/refunds/policy.rb', 'class RefundPolicy\nend\n');
  commitWithStableHash(repo, 'Alex', '2026-11-22T09:00:00Z', 'Add the refund policy');
  repo.git('branch', '--move', 'main');
  repo.git('switch', '--quiet', '--create', 'refund-window');
  repo.write('app/refunds/policy.rb', 'class RefundPolicy\n  WINDOW_DAYS = 14\nend\n');
  repo.write(`decisions/2026/11/${refundWindow.id}.md`, renderDecision(refundWindow));
  commitWithStableHash(repo, 'Alex', '2026-11-23T14:05:00Z', 'Limit refunds to 14 days');
}

const guestEmail: Decision = {
  id: '2026-11-24-guest-email',
  status: 'assumed',
  title: 'guest email',
  question: 'Should guest orders keep the email address after delivery?',
  options: ['Keep it', 'Delete it after 30 days'],
  assumed: 1,
  decision: 'Delete it after 30 days',
  decidedBy: 'agent',
  via: 'agent',
  awaiting: 'alex',
  paths: ['db'],
  priority: 'can-wait',
  askedBy: 'codex',
  askedAt: '2026-11-24T09:31:05Z',
  decidedAt: '2026-11-24T09:31:05Z',
};

export function openQuestionFromCodex(repo: Repo): void {
  repo.write(`decisions/2026/11/${guestEmail.id}.md`, renderDecision(guestEmail));
  const events = asked(guestEmail, '2026-11-24T09:31:06Z');
  repo.write('.git/notmycall/events.jsonl', events.map((event) => `${JSON.stringify(event)}\n`).join(''));
}

const redisQueue: Decision = {
  id: '2026-03-02-email-queue',
  status: 'superseded',
  title: 'email queue',
  question: 'Which queue sends the emails?',
  options: ['Redis', 'Postgres'],
  chosen: 0,
  decision: 'Redis',
  decidedBy: 'alex',
  via: 'inbox',
  priority: 'can-wait',
  askedBy: 'codex',
  askedAt: '2026-03-02T10:20:00Z',
  decidedAt: '2026-03-02T12:00:00Z',
  supersededBy: '2026-11-17-email-queue-postgres',
};

const postgresQueue: Decision = {
  id: '2026-11-17-email-queue-postgres',
  status: 'decided',
  title: 'email queue postgres',
  question: 'Which queue sends the emails now that we run Postgres only?',
  options: ['Postgres', 'SQS'],
  chosen: 0,
  decision: 'Postgres',
  decidedBy: 'alex',
  via: 'inbox',
  priority: 'can-wait',
  askedBy: 'claude-code',
  askedAt: '2026-11-17T08:45:00Z',
  decidedAt: '2026-11-17T09:30:00Z',
  supersedes: redisQueue.id,
};

export function supersededQueue(repo: Repo): void {
  const beforeItWasReplaced: Decision = { ...redisQueue, status: 'decided', supersededBy: undefined };
  repo.write(`decisions/2026/03/${redisQueue.id}.md`, renderDecision(beforeItWasReplaced));
  commitWithStableHash(repo, 'Alex', '2026-03-02T12:05:00Z', 'Send emails through Redis');
  repo.write(`decisions/2026/03/${redisQueue.id}.md`, renderDecision(redisQueue));
  repo.write(`decisions/2026/11/${postgresQueue.id}.md`, renderDecision(postgresQueue));
  commitWithStableHash(repo, 'Alex', '2026-11-17T09:35:00Z', 'Send emails through Postgres');
}
