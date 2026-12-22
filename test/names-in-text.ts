import type { Client } from '@modelcontextprotocol/client';
import { buildSchemas } from '../src/schema.js';
import { TEXTS } from '../src/texts.js';

export interface KnownNames {
  flags: Map<string, Set<string>>;
  names: Set<string>;
  resources: Set<string>;
}

const COMMAND = /^notmycall (\S+)/;
const RESOURCE = /^notmycall:\/\//;
const NAME = /^[a-z]+(?:_[a-z]+)+$/;
const FLAG = /--[a-z][a-z-]*/g;

function usageFlags(): Map<string, Set<string>> {
  const usages = Object.entries(TEXTS).filter(([key]) => key.startsWith('usage.'));
  return new Map(
    usages.map(([key, usage]) => [key.slice('usage.'.length), new Set([...usage.matchAll(FLAG)].map(([flag]) => flag))]),
  );
}

function propertyNames(node: unknown): string[] {
  if (typeof node !== 'object' || node === null) return [];
  const own = 'properties' in node ? Object.keys(node.properties as object) : [];
  return [...own, ...Object.values(node).flatMap(propertyNames)];
}

export async function knownNames(client: Client): Promise<KnownNames> {
  const { tools } = await client.listTools();
  const schemas = buildSchemas();
  const names = [
    ...tools.map(({ name }) => name),
    ...propertyNames(schemas['tools.v1.json']),
    ...propertyNames(schemas['notmycall.v1.json']),
  ];
  const { prompts } = await client.listPrompts();
  names.push(...prompts.map(({ name }) => name));
  const { resources } = await client.listResources();
  return { flags: usageFlags(), names: new Set(names), resources: new Set(resources.map(({ uri }) => uri)) };
}

export function codeSpans(markdown: string): string[] {
  return [...markdown.matchAll(/`([^`\n]+)`/g)].map(([, span]) => span!);
}

export function namesMissing(markdown: string, { flags, names, resources }: KnownNames): string[] {
  const missing: string[] = [];
  for (const span of codeSpans(markdown)) {
    const command = COMMAND.exec(span)?.[1];
    if (command === undefined) {
      if (NAME.test(span) ? !names.has(span) : RESOURCE.test(span) && !resources.has(span)) missing.push(span);
      continue;
    }
    const known = flags.get(command);
    if (known === undefined) {
      missing.push(span);
      continue;
    }
    for (const [flag] of span.matchAll(FLAG)) if (!known.has(flag)) missing.push(`${span}: ${flag}`);
  }
  return missing;
}
