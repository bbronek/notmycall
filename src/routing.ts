import picomatch from 'picomatch';
import { peopleOnlyKinds } from './config.js';
import { text } from './texts.js';
import {
  PRIORITIES,
  type AgentDecider,
  type Area,
  type Config,
  type Person,
  type Policy,
  type Route,
  type RouteQuery,
} from './types.js';
import { posixPath } from './values.js';

interface Skip {
  sentence:
    | 'route.agent_asked'
    | 'route.past_priority'
    | 'route.people_only_area'
    | 'route.people_only_kind'
    | 'route.people_only_policy';
  words: Record<string, string>;
}

export function kindsOf(config: Config): string[] {
  return Object.values(config.roles).flat();
}

export function resolveRoute(config: Config, query: RouteQuery): Route {
  const [route, skip] = routeByFile(config, query);
  if (skip === undefined) return route;
  const words = { ...skip.words, because: route.because, person: route.decider.key };
  return { ...route, because: text(skip.sentence, words) };
}

function routeByFile(config: Config, query: RouteQuery): [Route, Skip?] {
  const area = matchArea(config.areas, query.paths ?? []);
  const kind = query.kind;
  const role = kind === undefined ? undefined : roleFor(config, kind);
  const route = (decider: Person, matchedBy: Route['matchedBy'], because: string): Route => ({
    decider,
    ...(area === undefined ? {} : { area }),
    ...(role === undefined ? {} : { role }),
    matchedBy,
    because: kind && role === undefined ? text('route.no_role', { kind, because }) : because,
  });

  if (kind !== undefined && role !== undefined) {
    const [rule, decider] = deciderByRole(config, role, area);
    const candidate = firstAgent(config, role, decider.key);
    const skip = candidate === undefined ? undefined : skipped(config, query, candidate);
    const agent = skip === undefined ? candidate : undefined;
    const words = {
      role,
      kind,
      person: decider.key,
      ...(area === undefined ? {} : { area: area.name }),
      ...(candidate === undefined ? {} : { agent: candidate.key }),
    };
    const answered = route(decider, rule.matchedBy, text(agent === undefined ? rule.person : rule.agent, words));
    return [agent === undefined ? answered : { ...answered, agent }, skip];
  }

  if (area !== undefined) {
    const owner = person(config, area.owner);
    return [route(owner, 'area', text('route.area', { person: owner.key, area: area.name }))];
  }

  return [route(person(config, config.default), 'default', text('route.default'))];
}

const ROLE_RULES = {
  owner: { matchedBy: 'role+area', person: 'route.role_owner', agent: 'route.agent_area' },
  anywhere: { matchedBy: 'role', person: 'route.role_anywhere', agent: 'route.agent_role' },
  first: { matchedBy: 'role', person: 'route.role_first', agent: 'route.agent_role' },
  agents: { matchedBy: 'role', person: 'route.agent_only', agent: 'route.agent_role' },
} as const;

type RoleRule = (typeof ROLE_RULES)[keyof typeof ROLE_RULES];

function deciderByRole(config: Config, role: string, area: Area | undefined): [RoleRule, Person] {
  if (area !== undefined) {
    const owner = person(config, area.owner);
    if (owner.roles.includes(role)) return [ROLE_RULES.owner, owner];
  }
  const holder = Object.values(config.people).find((candidate) => candidate.roles.includes(role));
  if (holder !== undefined) return [area === undefined ? ROLE_RULES.first : ROLE_RULES.anywhere, holder];
  const agent = Object.values(config.agents ?? {}).find((candidate) => candidate.roles.includes(role));
  return [ROLE_RULES.agents, person(config, agent?.owner)];
}

function firstAgent(config: Config, role: string, owner: string): AgentDecider | undefined {
  return Object.values(config.agents ?? {}).find((agent) => agent.owner === owner && agent.roles.includes(role));
}

function skipped(config: Config, query: RouteQuery, agent: AgentDecider): Skip | undefined {
  const { kind, priority } = query;
  let skip: Skip | undefined =
    kind !== undefined && peopleOnlyKinds(config).includes(kind)
      ? { sentence: 'route.people_only_kind', words: { agent: agent.key, kind } }
      : undefined;
  for (const { match, peopleOnly } of config.policies) {
    if (peopleOnly === undefined || !matches(config, match, query)) continue;
    skip = peopleOnly ? policySkip(match, agent.key) : undefined;
  }
  if (skip !== undefined) return skip;
  if (priority !== undefined && PRIORITIES.indexOf(priority) > PRIORITIES.indexOf(agent.maxPriority)) {
    return { sentence: 'route.past_priority', words: { agent: agent.key, priority } };
  }
  if (query.askedBy === agent.key) return { sentence: 'route.agent_asked', words: { agent: agent.key } };
  return undefined;
}

function policySkip(match: Policy['match'], agent: string): Skip {
  if (match.area !== undefined) return { sentence: 'route.people_only_area', words: { agent, area: match.area } };
  if (match.kind !== undefined && match.paths === undefined) {
    return { sentence: 'route.people_only_kind', words: { agent, kind: match.kind } };
  }
  return { sentence: 'route.people_only_policy', words: { agent } };
}

function matches(config: Config, match: Policy['match'], query: RouteQuery): boolean {
  const paths = (query.paths ?? []).map(posixPath);
  const area = config.areas.find((candidate) => candidate.name === match.area);
  const touches = (globs: string[]) => paths.some(picomatch(globs, { dot: true, windows: false }));
  return (
    (match.kind === undefined || match.kind === query.kind) &&
    (match.area === undefined || (area !== undefined && touches(area.paths))) &&
    (match.paths === undefined || touches(match.paths))
  );
}

function roleFor(config: Config, kind: string): string | undefined {
  return Object.entries(config.roles).find(([, kinds]) => kinds.includes(kind))?.[0];
}

export function matchArea(areas: Area[], paths: string[]): Area | undefined {
  const posixPaths = paths.map(posixPath);
  let best: { area: Area; matched: number } | undefined;
  for (const area of areas) {
    const matches = picomatch(area.paths, { dot: true, windows: false });
    const matched = posixPaths.filter(matches).length;
    if (matched > 0 && matched >= (best?.matched ?? 0)) best = { area, matched };
  }
  return best?.area;
}

function person(config: Config, key: string | undefined): Person {
  const found = key !== undefined && Object.hasOwn(config.people, key) ? config.people[key] : undefined;
  if (found === undefined) throw new Error(`The config names ${key}, who is not under people.`);
  return found;
}
