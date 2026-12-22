import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendEvent, type LogEvent, readEvents } from '../../src/state.js';
import { removeFolder } from '../remove-folder.js';

describe('readEvents', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'notmycall-'));
  });

  afterEach(() => {
    removeFolder(dir);
  });

  it('skips lines it cannot read and fields it does not know, and reads CRLF line endings', async () => {
    const lines = [
      '{"at":"2027-01-12T10:09:41.000Z","event":"ask","id":"guest-checkout","handed_to":"sam"}',
      '{"at":"2027-01-12T10:09:42.000Z","event":"deliv',
      '{"at":"2027-01-12T10:09:43.000Z","event":"snoozed","id":"guest-checkout"}',
      '["not", "an", "event"]',
      '{"event":"find"}',
      '{"at":"2027-01-12T10:09:44.000Z","event":"answered","id":"guest-checkout","priority":"someday"}',
    ];
    writeFileSync(join(dir, 'events.jsonl'), `${lines.join('\r\n')}\r\n`);
    expect(await readEvents(dir)).toEqual([
      { at: '2027-01-12T10:09:41.000Z', event: 'ask', id: 'guest-checkout' },
      { at: '2027-01-12T10:09:44.000Z', event: 'answered', id: 'guest-checkout' },
    ]);
  });

  it('reads who decides and what a guard hit matched, and still reads lines logged without them', async () => {
    const answered: LogEvent = {
      at: '2027-01-12T11:00:00.000Z',
      event: 'answered',
      id: 'guest-checkout',
      decider: 'priya',
    };
    const hit: LogEvent = {
      at: '2027-01-12T11:05:00.000Z',
      event: 'guard_hit',
      id: 'guest-checkout',
      priority: 'can-wait',
      askedBy: 'codex',
      matchState: 'open',
      matchAskedBy: 'claude-code',
    };
    writeFileSync(join(dir, 'events.jsonl'), '{"at":"2027-01-12T10:09:41.000Z","event":"ask","asked_by":"codex"}\n');
    await appendEvent(dir, answered);
    await appendEvent(dir, hit);
    expect(await readEvents(dir)).toEqual([
      { at: '2027-01-12T10:09:41.000Z', event: 'ask', askedBy: 'codex' },
      answered,
      hit,
    ]);
  });
});
