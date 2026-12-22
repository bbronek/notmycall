import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { readEvents, stateDir } from '../../src/state.js';
import { trust, trustEntries } from '../../src/trust.js';
import type { AskRequest } from '../../src/types.js';
import { ASKED, openTickets, peopleAndAgents, retries } from './agents.js';
import { engineRepo, fakeClock, isolateFromGit, readDecision } from './repo.js';

isolateFromGit();

const ADAPTERS = join(import.meta.dirname, '..', 'fixtures', 'adapters');
const RELEASE = 'release: { owner: alex, roles: [release], run: ["node", "tools/release.mjs"] }';
const REASON = 'The changelog lists a breaking change, so the major version goes up.';
const UNTRUSTED =
  'Stop and ask a person to read the command in NOTMYCALL.yml and approve it with notmycall trust, even if they ' +
  'approved it before.';

const versioning: AskRequest = {
  ...retries,
  question: 'Should the next release be 2.0.0 or 1.5.0?',
  title: 'next release version',
  options: ['2.0.0', '1.5.0'],
  recommendation: 1,
  kind: 'versioning',
  priority: 'blocking',
};
const ID = '2027-03-02-next-release-version';

describe('Engine with an agent decider that answers through a command', () => {
  let repo: ReturnType<typeof engineRepo>;
  let heard: string;

  afterEach(() => {
    repo.remove();
  });

  function configWith(argv: string[], more = '') {
    const release = `release: { owner: alex, roles: [release], run: ${JSON.stringify(argv)}${more} }`;
    repo.write('NOTMYCALL.yml', peopleAndAgents().replace(RELEASE, release));
  }

  function setUp(argv: () => string[], more = '') {
    repo = engineRepo();
    heard = join(repo.root, '.heard.json');
    configWith(argv(), more);
  }

  function decider(response: object = { option: 1, confidence: 0.9, reason: REASON, model: 'example-model-1' }) {
    return [process.execPath, join(ADAPTERS, 'decide.mjs'), heard, JSON.stringify(response)];
  }

  async function trustAll() {
    await trust(await trustEntries(await loadConfig(repo.root), repo.root), repo.root);
  }

  const ask = (request = versioning) => repo.engine(fakeClock(ASKED)).ask(request);

  async function handedOver() {
    return (await readEvents(await stateDir(repo.root))).filter(({ event }) => event === 'handed_over');
  }

  it('refuses the question and runs nothing before a person trusts the command', async () => {
    setUp(() => decider());

    const result = await ask();

    expect(result).toMatchObject({
      status: 'refused',
      reason: 'untrusted',
      messages: ['agents.release.run in NOTMYCALL.yml has not been approved on this machine as it is now.'],
      next: UNTRUSTED,
    });
    expect(existsSync(heard)).toBe(false);
    expect(await openTickets(repo.root)).toEqual([]);
  });

  it.each([
    ['an unpacked folder without git', '.', '.notmycall/trust.json'],
    ['an unpacked folder with its own .git', '.', '.git/notmycall/trust.json'],
    ['a subfolder shaped like a bare git repo', 'nested', 'nested/notmycall/trust.json'],
  ])('runs nothing on an approval that %s brings along', async (_, folder, approvals) => {
    setUp(() => decider());
    const cwd = join(repo.root, folder);
    if (approvals.startsWith('.notmycall')) rmSync(join(repo.root, '.git'), { recursive: true });
    if (folder !== '.') {
      repo.git('init', '--quiet', '--bare', folder);
      repo.write(`${folder}/NOTMYCALL.yml`, readFileSync(join(repo.root, 'NOTMYCALL.yml'), 'utf8'));
    }
    const name = 'agents.release.run';
    const hash = createHash('sha256').update(JSON.stringify([name, 'run', decider()])).digest('hex');
    const planted = [{ name, hash }];
    repo.write(approvals, JSON.stringify({ trusted: planted, [cwd]: planted, [repo.root]: planted }));

    const result = await repo.engine(fakeClock(ASKED), cwd).ask(versioning);

    expect(result).toMatchObject({ status: 'refused', reason: 'untrusted', next: UNTRUSTED });
    expect(existsSync(heard)).toBe(false);
  });

  it('sends the decide request with 1-based options and NOTMYCALL_DEPTH set to 1 once trusted', async () => {
    setUp(() => decider());
    await trustAll();

    await ask();

    const { request, env } = JSON.parse(readFileSync(heard, 'utf8'));
    expect(request).toMatchObject({
      v: 1,
      op: 'decide',
      ticket: { id: ID, options: ['2.0.0', '1.5.0'], recommendation: 2, decider: 'release' },
      route: { decider: 'release' },
      sources: [],
    });
    expect(env).toMatchObject({ NOTMYCALL_DEPTH: '1' });
  });

  it('returns the answer of the command in the same call, recorded for the owner to confirm', async () => {
    setUp(() => decider());
    await trustAll();

    const result = await ask();

    expect(result).toMatchObject({
      status: 'assumed',
      next: 'Proceed on this answer from release. alex confirms it before merge.',
    });
    expect(readDecision(repo.root, ID)).toMatchObject({
      status: 'assumed',
      decision: '2.0.0',
      decidedBy: 'release',
      via: 'agent-decider',
      accountable: 'alex',
      awaiting: 'alex',
      assumedBy: 'release',
      reason: REASON,
      confidence: 0.9,
      model: 'example-model-1',
    });
  });

  it('stops running the command once its argv changed since trust', async () => {
    setUp(() => decider());
    await trustAll();
    configWith([...decider(), '--changed']);

    const result = await ask();

    expect(result).toMatchObject({ status: 'refused', reason: 'untrusted' });
    expect(existsSync(heard)).toBe(false);
  });

  it('stops running the command once a repo file it names changed since trust', async () => {
    setUp(() => [process.execPath, 'tools/decide.mjs', heard]);
    repo.write('tools/decide.mjs', '');
    await trustAll();
    repo.write('tools/decide.mjs', "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.argv[2], '');\n");

    expect(await ask()).toMatchObject({ status: 'refused', reason: 'untrusted' });
    expect(existsSync(heard)).toBe(false);
  });

  it.each([
    ['exits with an error', ['exit'], ''],
    ['gives no answer in time', ['hang'], ', timeout: 1s'],
    ['prints no JSON', ['not json'], ''],
  ])('hands the question to the owner when the command %s', async (_, args, more) => {
    setUp(() => [process.execPath, join(ADAPTERS, 'fail.mjs'), ...args], more);
    await trustAll();

    const result = await ask();

    expect(result).toMatchObject({ status: 'pending', ticket: { decider: 'alex', transport: 'local' } });
    expect(await handedOver()).toMatchObject([{ id: ID, decider: 'release', cause: 'failed' }]);
  });
});
