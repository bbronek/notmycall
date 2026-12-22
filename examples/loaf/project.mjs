import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT = fileURLToPath(new URL('./project/', import.meta.url));

const HISTORY = [
  {
    at: '2026-09-14T09:00:00Z',
    author: 'Alex',
    subject: 'Set up the shop',
    files: ['README.md', 'package.json', 'src/orders.ts'],
  },
  {
    at: '2026-09-16T11:30:00Z',
    author: 'Priya',
    subject: 'Say who makes which call',
    files: ['NOTMYCALL.yml'],
  },
  {
    at: '2026-09-21T10:30:00Z',
    author: 'Jordan',
    subject: 'Keep orders after an account is closed',
    files: ['db/schema.sql', 'decisions/2026/09/2026-09-21-closed-accounts.md'],
  },
  {
    at: '2026-09-28T14:10:00Z',
    author: 'Alex',
    subject: 'Sign customers in with a link',
    files: ['src/auth/session.ts', 'decisions/2026/09/2026-09-28-sign-in.md'],
  },
  {
    at: '2026-10-06T09:40:00Z',
    author: 'Alex',
    subject: 'Refuse a refund while the loaf bakes',
    files: ['src/refunds/policy.ts', 'decisions/2026/10/2026-10-06-refund-loaf-oven.md'],
  },
  {
    at: '2026-10-19T12:55:00Z',
    author: 'Sam',
    subject: 'Offer delivery windows of two hours',
    files: ['src/delivery/slots.ts', 'decisions/2026/10/2026-10-19-delivery-window.md'],
  },
  {
    at: '2026-11-09T17:05:00Z',
    author: 'Jordan',
    subject: 'Round discounted prices down',
    files: ['src/pricing/plans.ts', 'decisions/2026/11/2026-11-09-round-prices.md'],
  },
];

const PERSONAL = /^(?:GIT_|NOTMYCALL_|SLACK_|XDG_)/;

function environmentWithHome(home) {
  const kept = Object.entries(process.env).filter(([name]) => !PERSONAL.test(name));
  return {
    ...Object.fromEntries(kept),
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
  };
}

export function createLoaf(dir) {
  const root = realpathSync.native(dir);
  const home = join(root, 'home');
  const repo = join(root, 'loaf');
  mkdirSync(home);
  mkdirSync(repo);
  writeFileSync(join(home, '.gitconfig'), '');
  const env = environmentWithHome(home);
  const git = (args, extra) => execFileSync('git', args, { cwd: repo, env: { ...env, ...extra } });

  git(['init', '--quiet', '--initial-branch=main']);
  for (const { at, author, subject, files } of HISTORY) {
    for (const file of files) cpSync(join(PROJECT, file), join(repo, file), { recursive: true });
    git(['add', '--all']);
    const email = `${author.toLowerCase()}@example.com`;
    git(['-c', `user.name=${author}`, '-c', `user.email=${email}`, 'commit', '--quiet', '--message', subject], {
      GIT_AUTHOR_DATE: at,
      GIT_COMMITTER_DATE: at,
    });
  }
  git(['config', 'user.name', 'Alex']);
  git(['config', 'user.email', 'alex@example.com']);
  return { repo, env };
}
