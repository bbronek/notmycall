import { once } from 'node:events';
import { registerHooks } from 'node:module';
import type { Decision } from '../../../src/types.js';

registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(context.parentURL?.endsWith('.ts') ? specifier.replace(/^(\..*)\.js$/, '$1.ts') : specifier, context),
});

const { DecisionLog } = await import('../../../src/decisions.js');

const [root, state, count] = process.argv.slice(2) as [string, string, string];
const log = new DecisionLog(root, state);
const asked: Omit<Decision, 'id'> = {
  status: 'assumed',
  title: 'Guest checkout',
  question: 'Should guests be able to check out without an account?',
  decision: 'Yes, email only',
  decidedBy: 'agent',
  decidedAt: '2027-01-12T10:09:41Z',
  via: 'agent',
  askedAt: '2027-01-12T10:09:41Z',
};

process.stdout.write('ready\n');
await once(process.stdin, 'data');

const ids = Array.from({ length: Number(count) }, () =>
  log.makeId(asked, new Date(asked.decidedAt), (id) => log.write({ ...asked, id }, { exclusive: true }) !== undefined),
);
process.stdout.write(`${JSON.stringify(ids)}\n`);
