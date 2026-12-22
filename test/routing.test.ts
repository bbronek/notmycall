import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseConfig} from '../src/config.js';
import { resolveRoute } from '../src/routing.js';
import type { Priority } from '../src/types.js';

const read = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', 'config', name), 'utf8');
const example = parseConfig(read('example.yml'));
const aiCompany = parseConfig(read('ai-company.yml'));

const TEAM = `version: 1
people:
  priya: { role: product }
  sam: { role: tech-lead }
  alex: { role: product }
agents:
  pm: { owner: alex, roles: [product] }
  cto: { owner: sam, roles: [tech-lead] }
areas:
  - { name: checkout, paths: ["app/checkout/**"], owner: priya }
  - { name: search, paths: ["app/search/**"], owner: alex }
roles:
  product: [scope]
  tech-lead: [architecture]
default: priya
`;
const team = parseConfig(TEAM);

interface AgentRow {
  label: string;
  path: string;
  kind: string;
  priority: Priority;
  askedBy: string;
  agent?: string;
  decider: string;
  because: string;
}

describe('resolveRoute', () => {
  it.each([
    ['app/checkout/cart.rb', 'scope', 'priya', 'product decides scope, and priya owns checkout'],
    ['app/search/query.rb', 'scope', 'sam', 'product decides scope, and sam owns search'],
    [
      'app/checkout/cart.rb',
      'dependencies',
      'alex',
      'tech-lead decides dependencies, wherever the code is',
    ],
    ['app/checkout/cart.rb', undefined, 'priya', 'priya owns checkout'],
    ['lib/tasks/cleanup.rake', undefined, 'alex', 'nothing claims this, so it goes to the default'],
    [undefined, 'pricing', 'priya', 'product decides pricing, and priya is first with that role'],
  ])('routes %s and %s to %s in the example file, with no agent', (path, kind, decider, because) => {
    const route = resolveRoute(example, { kind, paths: path === undefined ? undefined : [path] });

    expect([route.decider.key, route.agent, route.because]).toEqual([decider, undefined, because]);
  });

  it.each<AgentRow>([
    {
      label: 'an architecture question',
      path: 'app/search/query.rb',
      kind: 'architecture',
      priority: 'can-wait',
      askedBy: 'dev-1',
      agent: 'cto',
      decider: 'alex',
      because: 'tech-lead decides architecture, and cto answers first for alex',
    },
    {
      label: 'a scope question',
      path: 'app/search/query.rb',
      kind: 'scope',
      priority: 'can-wait',
      askedBy: 'dev-1',
      agent: 'pm',
      decider: 'priya',
      because: 'product decides scope, and pm answers first for priya',
    },
    {
      label: 'a blocking scope question',
      path: 'app/search/query.rb',
      kind: 'scope',
      priority: 'blocking',
      askedBy: 'dev-1',
      decider: 'priya',
      because: 'product decides scope, and priya is accountable for pm. blocking questions go past pm to priya.',
    },
    {
      label: 'an architecture question about billing',
      path: 'app/billing/invoice.rb',
      kind: 'architecture',
      priority: 'can-wait',
      askedBy: 'dev-1',
      decider: 'alex',
      because:
        'tech-lead decides architecture, wherever the code is. ' +
        'billing is for people only, so alex answers without cto.',
    },
    {
      label: 'a security question',
      path: 'lib/tasks/cleanup.rake',
      kind: 'security',
      priority: 'blocking',
      askedBy: 'dev-1',
      decider: 'alex',
      because:
        'tech-lead decides security, and alex is first with that role. ' +
        'security is for people only, so alex answers without cto.',
    },
    {
      label: 'a question the agent asked',
      path: 'lib/tasks/cleanup.rake',
      kind: 'dependencies',
      priority: 'can-wait',
      askedBy: 'cto',
      decider: 'alex',
      because: 'tech-lead decides dependencies, and alex is first with that role. cto asked this, so alex answers it.',
    },
  ])('routes $label to $agent for $decider in the agent example file', (row) => {
    const route = resolveRoute(aiCompany, { ...row, paths: [row.path] });

    expect([route.agent?.key, route.decider.key, route.because]).toEqual([row.agent, row.decider, row.because]);
  });

  it.each([
    [
      'app/search/query.rb',
      'scope',
      'pm',
      'alex',
      'product decides scope, alex owns search, and pm answers first for alex',
    ],
    [
      'app/checkout/cart.rb',
      'architecture',
      'cto',
      'sam',
      'tech-lead decides architecture, and cto answers first for sam',
    ],
    ['app/checkout/cart.rb', 'scope', undefined, 'priya', 'product decides scope, and priya owns checkout'],
  ])('lets an agent answer %s %s only for the owner of its role there', (path, kind, agent, decider, because) => {
    const route = resolveRoute(team, { kind, paths: [path], priority: 'can-wait' });

    expect([route.agent?.key, route.decider.key, route.because]).toEqual([agent, decider, because]);
  });

  it('keeps a question for people when a policy matches its kind and paths', () => {
    const route = resolveRoute(aiCompany, { kind: 'refunds', paths: ['app/billing/refunds/issue.rb'] });

    expect([route.agent, route.decider.key, route.because]).toEqual([
      undefined,
      'priya',
      'support decides refunds, and priya is accountable for support. ' +
        'A policy keeps this question for people, so priya answers without support.',
    ]);
  });

  it('keeps an area for people when any of the paths lies in it', () => {
    const config = parseConfig(`${TEAM}policies:\n  - { match: { area: checkout }, people_only: true }\n`);

    const paths = ['app/search/a.rb', 'app/search/b.rb', 'app/checkout/c.rb'];

    const route = resolveRoute(config, { kind: 'scope', paths });

    expect([route.area?.name, route.agent, route.because]).toEqual([
      'search',
      undefined,
      'product decides scope, and alex owns search. checkout is for people only, so alex answers without pm.',
    ]);
  });

  it('lets a later policy give a people-only kind back to agents', () => {
    const policies = `policies:
  - { match: { kind: architecture }, people_only: true }
  - { match: { kind: architecture, paths: ["app/search/**"] }, people_only: false }
`;
    const config = parseConfig(`${TEAM}${policies}`);

    const inSearch = resolveRoute(config, { kind: 'architecture', paths: ['app/search/query.rb'] });
    const elsewhere = resolveRoute(config, { kind: 'architecture', paths: ['lib/jobs.rb'] });

    expect([inSearch.agent?.key, elsewhere.agent]).toEqual(['cto', undefined]);
    expect(elsewhere.because).toBe(
      'tech-lead decides architecture, and sam is first with that role. ' +
        'architecture is for people only, so sam answers without cto.',
    );
  });

  it('sends an urgent question past an agent that leaves max_priority at its default', () => {
    const route = resolveRoute(team, { kind: 'architecture', priority: 'urgent' });

    expect([route.agent, route.because]).toEqual([
      undefined,
      'tech-lead decides architecture, and sam is first with that role. urgent questions go past cto to sam.',
    ]);
  });
});
