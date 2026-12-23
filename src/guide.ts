import { loadConfig } from './config.js';
import { CONFIG_FILE } from './names.js';
import { PROMPTS } from './prompts.js';
import { text } from './texts.js';
import { type Area, type Config, NotMyCallError, type Person, PRIORITIES, type Priority, type SourceGlobs } from './types.js';

export const TOPICS = [
  'overview',
  'setup',
  'ask',
  'answer',
  'owners',
  'specs',
  'history',
  'merge',
  'tools',
] as const;

type Topic = (typeof TOPICS)[number];

export const CONFIG_TOPIC = 'config';

export interface GuideTopic {
  topic: Topic | typeof CONFIG_TOPIC;
  title: string;
  text: string;
}

const listed = new Intl.ListFormat('en', { type: 'conjunction' });

function values(topic: Topic): Record<string, string> {
  if (topic === 'overview') return { topics: TOPICS.slice(1).join(', '), config: CONFIG_TOPIC };
  if (topic === 'tools') return { prompts: listed.format(PROMPTS.map(({ name, title }) => `${name} (${title})`)) };
  return {};
}

export function isTopic(name: string): name is Topic {
  return (TOPICS as readonly string[]).includes(name);
}

function guideTopic(topic: Topic): GuideTopic {
  return {
    topic,
    title: text(`guide.${topic}_title`),
    text: text(`guide.${topic}`, values(topic)),
  };
}

export function guideTopics(topic?: Topic): GuideTopic[] {
  return (topic === undefined ? TOPICS : [topic]).map(guideTopic);
}

export function renderGuide(topics: GuideTopic[]): string {
  return topics.map(({ title, text }) => `## ${title}\n\n${text}`).join('\n\n');
}

const UNITS = [
  ['day', 24 * 60 * 60 * 1000],
  ['hour', 60 * 60 * 1000],
  ['minute', 60 * 1000],
  ['second', 1000],
] as const;

function duration(ms: number): string {
  const [unit, size] = UNITS.find(([, size]) => ms % size === 0) ?? UNITS[3];
  return new Intl.NumberFormat('en', { style: 'unit', unit, unitDisplay: 'long' }).format(ms / size);
}

function section(heading: string, lines: string[]): string {
  return `## ${heading}\n\n${lines.join('\n')}`;
}

function personLine(person: Person): string {
  const label = person.name === undefined ? person.key : `${person.key} (${person.name})`;
  const roles = listed.format(person.roles);
  if (person.roles.length === 0) return `- ${text('explain.person_role_none', { person: label })}`;
  return `- ${text(person.roles.length === 1 ? 'explain.person_role' : 'explain.person_roles', { person: label, roles })}`;
}

function areaLine({ name: area, paths, owner }: Area): string {
  return `- ${text('explain.area', { area, paths: paths.join(', '), owner })}`;
}

function priorityLine(config: Config, priority: Priority): string {
  if (priority === 'urgent' && !config.limits.allowUrgent) return `- ${text('explain.urgent_off')}`;
  const { waitMs } = config.priorities[priority];
  const wait = waitMs === 0 ? text('explain.wait_none') : text('explain.wait', { duration: duration(waitMs) });
  return `- ${text('explain.priority', { priority, wait })}`;
}

function fallbackLines({ mode, afterMs, neverAssume }: Config['fallback']): string[] {
  if (mode === 'wait') return [text('explain.fallback_wait')];
  const assume = text('explain.fallback_assume', { duration: duration(afterMs) });
  if (neverAssume.length === 0) return [assume];
  return [assume, text('explain.fallback_never_assume', { kinds: listed.format(neverAssume) })];
}

function areaLines({ areas }: Config): string[] {
  return areas.length === 0 ? [text('explain.areas_none')] : areas.map(areaLine);
}

function roleLine([role, kinds]: [string, string[]]): string {
  return `- ${text('explain.role', { role, kinds: listed.format(kinds) })}`;
}

function roleLines({ roles }: Config): string[] {
  const lines = Object.entries(roles).map(roleLine);
  return lines.length === 0 ? [text('explain.roles_none')] : lines;
}

function priorityLines(config: Config): string[] {
  const { notify } = config;
  const delivery =
    notify.via === 'slack' && notify.slack !== undefined
      ? text('explain.notify_slack', { channel: notify.slack.channel })
      : text('explain.notify_local');
  const rules = [text('explain.cap', { n: config.limits.openPerDecider }), ...fallbackLines(config.fallback), delivery];
  return [...PRIORITIES.map((priority) => priorityLine(config, priority)), '', rules.join(' ')];
}

function sourcesLine({ adrs, specs }: SourceGlobs): string {
  return text('explain.sources', { globs: [...adrs, ...specs].join(', ') });
}

function explainConfig(config: Config, file: string): string {
  if (config.source === undefined) return text('explain.solo', { file, person: config.default });
  return [
    text('explain.intro', { file }),
    section(text('explain.people_heading'), Object.values(config.people).map(personLine)),
    section(text('explain.areas_heading'), areaLines(config)),
    section(text('explain.roles_heading'), roleLines(config)),
    ...(config.sources ? [section(text('explain.sources_heading'), [sourcesLine(config.sources)])] : []),
    section(text('explain.default_heading'), [text('explain.default', { person: config.default })]),
    section(text('explain.priorities_heading'), priorityLines(config)),
  ].join('\n\n');
}

export async function configExplained(cwd: string): Promise<string> {
  try {
    const config = await loadConfig(cwd);
    return explainConfig(config, config.source ?? CONFIG_FILE);
  } catch (error) {
    if (!(error instanceof NotMyCallError)) throw error;
    return error.explained;
  }
}

export async function configTopic(cwd: string): Promise<GuideTopic> {
  return { topic: CONFIG_TOPIC, title: text('resource.config_title'), text: await configExplained(cwd) };
}
