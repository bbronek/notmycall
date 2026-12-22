import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runDoctor, runInit } from '../../src/init.js';
import { text } from '../../src/texts.js';
import { connectSlack } from '../../src/transports/slack.js';
import { createRepo } from '../git-repo.js';
import { fakeClock, isolateFromGit } from '../engine/repo.js';
import { CHANNEL, FakeSlack, platformError} from '../transports/fake-slack.js';

isolateFromGit();

const clock = fakeClock('2027-01-12T10:09:41Z');

const slackConfig = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'config', 'slack.yml'), 'utf8');

const tokenFix = text('slack.token_missing', { variable: 'SLACK_BOT_TOKEN' });

describe('runDoctor, the slack check', () => {
  let repo: ReturnType<typeof createRepo> & { root: string };
  let slack: FakeSlack;

  beforeEach(async () => {
    const created = createRepo();
    created.git('config', 'user.name', 'Priya Patel');
    repo = { ...created, root: created.git('rev-parse', '--show-toplevel').trim() };
    await runInit(repo.root);
    repo.write('NOTMYCALL.yml', slackConfig);
    slack = new FakeSlack();
  });

  afterEach(() => {
    repo.remove();
  });

  async function slackCheck() {
    const { ok, checks } = await runDoctor(repo.root, { ...clock, slack: async () => slack });
    return { ok, check: checks.find(({ check }) => check === 'slack') };
  }

  it('passes when the bot can read the channel, using only the scopes the app has', async () => {
    expect(await slackCheck()).toEqual({ ok: true, check: { check: 'slack', ok: true } });
    expect(slack.calls).toEqual([
      { method: 'auth.test', args: {} },
      { method: 'conversations.history', args: { channel: CHANNEL, limit: 1 } },
    ]);
  });

  it('asks for SLACK_BOT_TOKEN when there is none', async () => {
    const { ok, checks } = await runDoctor(repo.root, { ...clock, slack: () => connectSlack('') });

    expect(ok).toBe(false);
    expect(checks.at(-1)).toEqual({ check: 'slack', ok: false, fix: tokenFix });
  });

  it.each(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive'])(
    'asks for a working bot token when Slack answers %s',
    async (error) => {
      slack.fail('auth.test', platformError(error));

      expect(await slackCheck()).toEqual({
        ok: false,
        check: {
          check: 'slack',
          ok: false,
          fix: text('doctor.slack_token', { variable: 'SLACK_BOT_TOKEN', error }),
        },
      });
      expect(slack.calls.map(({ method }) => method)).toEqual(['auth.test']);
    },
  );

  it('asks for the channel ID when Slack does not know the channel', async () => {
    slack.known.delete(CHANNEL);

    expect((await slackCheck()).check).toEqual({
      check: 'slack',
      ok: false,
      fix: text('doctor.slack_channel', { channel: CHANNEL, file: 'NOTMYCALL.yml' }),
    });
  });

  it('asks to invite the app when it is not in the channel', async () => {
    slack.joined.delete(CHANNEL);

    expect((await slackCheck()).check).toEqual({
      check: 'slack',
      ok: false,
      fix: text('doctor.slack_not_in_channel', { channel: CHANNEL, bin: 'notmycall' }),
    });
  });

  it('asks to reinstall the app when it lacks a scope', async () => {
    slack.fail('conversations.history', platformError('missing_scope'));

    expect((await slackCheck()).check).toEqual({ check: 'slack', ok: false, fix: text('doctor.slack_scope') });
  });
});
