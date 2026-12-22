import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { text } from '../src/texts.js';
import type { SlackApi } from '../src/transports/slack.js';

interface Manifest {
  display_information: { name: string; description: string };
  features: { bot_user?: { display_name: string } };
  oauth_config: { scopes: { bot?: string[]; user?: string[] } };
  settings: { event_subscriptions?: unknown; interactivity?: { is_enabled: boolean }; socket_mode_enabled: boolean };
}

const manifest = parse(readFileSync(join(import.meta.dirname, '..', 'slack', 'manifest.yml'), 'utf8')) as Manifest;

type ScopesOfEverySlackMethod = { [Group in keyof SlackApi]: Record<keyof SlackApi[Group], string[]> };

const SCOPES: ScopesOfEverySlackMethod = {
  auth: { test: [] },
  chat: { postMessage: ['chat:write'], getPermalink: [] },
  reactions: { add: ['reactions:write'], get: ['reactions:read'] },
  conversations: {
    replies: ['channels:history', 'groups:history'],
    history: ['channels:history', 'groups:history'],
  },
};

const needed = [...new Set(Object.values(SCOPES).flatMap((methods) => Object.values<string[]>(methods).flat()))];

describe('the Slack app manifest', () => {
  it('asks for exactly the bot scopes of the Slack methods notmycall calls', () => {
    expect(manifest.oauth_config.scopes.bot?.toSorted()).toEqual(needed.toSorted());
    expect(manifest.oauth_config.scopes.user).toBeUndefined();
  });

  it('lists the same scopes in the fix doctor gives when one is missing', () => {
    const fix = text('doctor.slack_scope');
    for (const scope of needed) expect(fix).toContain(scope);
  });
});
