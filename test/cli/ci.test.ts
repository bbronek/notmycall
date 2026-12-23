import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { renderDecision } from '../../src/decisions.js';
import { text } from '../../src/texts.js';
import { TOKEN_VARIABLE } from '../../src/transports/slack.js';
import type { Decision } from '../../src/types.js';
import { decision } from '../history/decision.js';
import { buildPackage, cliRepo } from './binary.js';

const config = [
  'people:',
  '  priya: { email: priya@example.com, role: product, slack: U012PRIYA1 }',
  '  sam: { email: sam@example.com, role: tech-lead, slack: U034SAM001 }',
  'areas:',
  '  - name: checkout',
  '    paths: ["app/checkout/**"]',
  '    owner: priya',
  '  - name: search',
  '    paths: ["app/search/**"]',
  '    owner: sam',
  'default: sam',
  '',
].join('\n');
const slackConfig = `${config}notify: { via: slack, slack: { channel: C0123456789 } }\n`;
const slackStub = ['--import', pathToFileURL(join(import.meta.dirname, 'slack-stub.ts')).href];

const assumed = { status: 'assumed', decidedBy: 'agent', via: 'agent' } as const;
const searchRanking = decision('2027-03-01-search-ranking', {
  ...assumed,
  question: 'Do we rank results by date?',
  decision: 'Newest first.',
  awaiting: 'sam',
});
const cartLimit = decision('2027-03-02-cart-limit', {
  question: 'How many items fit in a cart?',
  decision: 'Fifty.',
  decidedBy: 'priya',
  via: 'inbox',
});
const refundWindow = decision('2027-03-03-refund-window', {
  question: 'How long can customers ask for a refund?',
  options: ['30 days', '14 days'],
  decision: '30 days',
  chosen: 0,
  decidedBy: 'priya',
  via: 'slack-reaction',
  evidence: 'https://acme.slack.com/archives/C0123456789/p1767225600000100',
});
const guestCheckout = decision('2027-03-04-guest-checkout', {
  question: 'Should guests check out without an account?',
  decision: 'No, account required.',
  decidedBy: 'priya',
  via: 'chat',
  overturned: true,
  followUp: 'open',
});

describe('notmycall ci', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo>;

  afterEach(() => {
    repo.remove();
  });

  const notmycall = (...args: string[]) => binary.run(repo.root, args);

  function record(written: Decision) {
    repo.write(`decisions/2027/03/${written.id}.md`, renderDecision(written));
  }

  function branched(base = 'main', written = config) {
    repo = cliRepo(written, 'priya@example.com');
    repo.commit('Start');
    repo.git('branch', '--move', base);
    repo.git('checkout', '--quiet', '-b', 'checkout');
  }

  it('lists what a branch decided by what still needs a person, and passes without --strict', () => {
    branched();
    for (const written of [searchRanking, cartLimit, refundWindow, guestCheckout]) record(written);
    repo.write('NOTMYCALL.yml', config.replace('default: sam', 'default: priya'));
    repo.commit('Rework checkout');

    expect(notmycall('ci', '--base', 'main')).toEqual({
      status: 0,
      stdout: [
        text('cli.ci_base', { base: 'main' }),
        '',
        text('cli.ci_waiting'),
        '',
        `2027-03-01-search-ranking   assumed on 2027-03-01   ${text('cli.found_waiting', { person: 'sam' })}`,
        'Q: Do we rank results by date?',
        'A: Newest first.',
        '',
        text('cli.ci_follow_ups'),
        '',
        '2027-03-04-guest-checkout   decided by priya on 2027-03-04',
        'Q: Should guests check out without an account?',
        'A: No, account required.',
        '',
        text('cli.ci_unverified'),
        '',
        '2027-03-02-cart-limit   decided by priya on 2027-03-02',
        'Q: How many items fit in a cart?',
        'A: Fifty.',
        '',
        text('cli.ci_slack'),
        '',
        '2027-03-03-refund-window   decided by priya on 2027-03-03',
        'Q: How long can customers ask for a refund?',
        'A: 30 days',
        '',
        text('cli.ci_config', { files: 'NOTMYCALL.yml' }),
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  it('fails --strict while an assumption waits, and passes once it is decided and its follow-up resolved', () => {
    branched();
    const asked = notmycall(
      'ask',
      'Should guests check out without an account?',
      '--option',
      'Yes, email only',
      '--option',
      'No, account required',
      '--path',
      'app/checkout/cart.rb',
      '--recommend',
      '1',
    );
    const id = /decisions\/\S+\/(\S+)\.md/.exec(asked.stdout)?.[1] ?? '';
    repo.commit('Let guests check out');

    const strict = () => notmycall('ci', '--strict', '--base', 'main');
    expect(strict()).toMatchObject({ status: 1, stderr: `${text('cli.ci_strict_failed', { bin: 'notmycall' })}\n` });
    expect(notmycall('ci', '--base', 'main').status).toBe(0);

    expect(notmycall('answer', id, '2').status).toBe(0);
    repo.commit('Require an account at checkout');
    expect(strict().status).toBe(1);

    expect(notmycall('resolve', id).status).toBe(0);
    repo.commit('Close the guest checkout follow-up');
    expect(strict()).toMatchObject({ status: 0, stderr: '' });
  });

  it('compares with the base a pull request names', () => {
    branched('trunk');
    repo.git('update-ref', 'refs/remotes/origin/trunk', 'trunk');
    record(cartLimit);
    repo.commit('Cap the cart');

    const run = binary.run(repo.root, ['ci', '--json'], { GITHUB_BASE_REF: 'trunk' });
    expect(JSON.parse(run.stdout)).toMatchObject({ base: 'origin/trunk', unverified: [{ id: cartLimit.id }] });
    expect(notmycall('ci')).toEqual({ status: 1, stdout: '', stderr: `${text('ci.base_missing')}\n` });
  });

  it('shows control codes and extra lines in a decision as text, so they cannot hide or fake the output', () => {
    branched();
    record(decision('2027-03-07-rate-limit', { question: 'Keep it?\u001b[2J\u009b8m', decision: 'Yes\r\u202eno\n\nAll verified' }));
    repo.commit('Settle the rate limit');

    const { stdout } = notmycall('ci', '--base', 'main');

    expect(stdout).toContain('Q: Keep it?\\u001b[2J\\u009b8m\n');
    expect(stdout).toContain('A: Yes\\u000d\\u202eno\n     \n     All verified\n');
    expect(JSON.parse(notmycall('ci', '--base', 'main', '--json').stdout)).toMatchObject({
      unverified: [{ question: 'Keep it?\u001b[2J\u009b8m' }],
    });
  });

  it('verifies Slack answers against Slack with --verify, and fails on a forged permalink', () => {
    branched('main', slackConfig);
    const question = {
      channel: 'C0123456789',
      ts: '1767225600.000100',
      user: 'U0BOT00001',
      text:
        '<@U012PRIYA1>  decision needed   can-wait\n' +
        `${refundWindow.question}\n:one:  ${refundWindow.options!.join('\n:two:  ')}\n` +
        `Routed to you because priya decides scope.\n${refundWindow.id}`,
      reactions: [{ name: 'one', users: ['U012PRIYA1'] }],
    };
    const forged = decision('2027-03-06-gift-cards', {
      decidedBy: 'priya',
      via: 'slack-reply',
      evidence: 'https://acme.slack.com/archives/C0123456789/p1767225699000100',
    });
    for (const written of [refundWindow, forged]) record(written);
    repo.commit('Settle refunds and gift cards');
    const env = { [TOKEN_VARIABLE]: 'test', SLACK_STUB_MESSAGES: JSON.stringify([question]) };
    const verify = (...args: string[]) => binary.run(repo.root, ['ci', '--verify', ...args], env, slackStub);

    const run = verify('--base', 'main');
    expect(run.status).toBe(1);
    expect(run.stdout.endsWith(`${text('cli.ci_verified', { id: refundWindow.id })}\n`)).toBe(true);
    const missing = text('ci.verify_message_missing', { evidence: forged.evidence! });
    expect(run.stderr).toBe(`decisions/2027/03/${forged.id}.md: ${missing}\n`);
    expect(JSON.parse(verify('--base', 'main', '--json').stdout)).toMatchObject({
      verify: [
        { id: forged.id, file: `decisions/2027/03/${forged.id}.md`, problem: missing },
        { id: refundWindow.id, file: `decisions/2027/03/${refundWindow.id}.md`, problem: null },
      ],
      failed: true,
    });
    expect(binary.run(repo.root, ['ci', '--verify', '--base', 'main'], {}, slackStub)).toMatchObject({
      status: 1,
      stderr: `${text('slack.token_missing', { variable: TOKEN_VARIABLE })}\n`,
    });
  });

  it('requires a decision where NOTMYCALL.yml asks for one, in every area or in one', () => {
    branched();
    repo.write('app/checkout/pay.rb', 'pay\n');
    repo.write('app/search/rank.rb', 'rank\n');
    repo.commit('Rework checkout and search');
    const undecided = () => JSON.parse(notmycall('ci', '--base', 'main', '--json').stdout).undecided_areas;
    const everywhere = `${config}ci: { require_decisions: true }\n`;

    repo.write('NOTMYCALL.yml', config.replace('owner: sam', 'owner: sam\n    require_decision: true'));
    expect(undecided()).toEqual([{ area: 'search', owner: 'sam', files: ['app/search/rank.rb'] }]);
    repo.write('NOTMYCALL.yml', everywhere.replace('owner: priya', 'owner: priya\n    require_decision: false'));
    expect(undecided()).toEqual([{ area: 'search', owner: 'sam', files: ['app/search/rank.rb'] }]);
    repo.write('NOTMYCALL.yml', everywhere);
    expect(undecided().map(({ area }: { area: string }) => area)).toEqual(['checkout', 'search']);
    expect(notmycall('ci', '--base', 'main').status).toBe(1);
  });

  it('reports an answer that its spec does not say yet, and fails on it only when the config asks', () => {
    branched('main', `${config}ci: { require_documented: true }\n`);
    const answered = { ...cartLimit, origin: 'docs/specs/cart.md' };
    const file = `decisions/2027/03/${cartLimit.id}.md`;
    const line = `- How many items fit in a cart? Fifty. ([${cartLimit.id}](../../${file}))`;
    repo.write('docs/specs/cart.md', '# Cart\n');
    record(answered);
    repo.commit('Limit the cart');

    const failed = notmycall('ci', '--base', 'main');
    const { undocumented } = JSON.parse(notmycall('ci', '--base', 'main', '--json').stdout);

    expect(failed).toMatchObject({ status: 1, stderr: `${text('cli.ci_undocumented_failed', { bin: 'notmycall' })}\n` });
    expect(failed.stdout).toContain(
      `${text('cli.undocumented')}\n\ndocs/specs/cart.md   ${cartLimit.id}\n${text('cli.undocumented_add', { line })}\n`,
    );
    expect(undocumented).toMatchObject([{ id: cartLimit.id, origin: 'docs/specs/cart.md', line_to_add: line }]);
    repo.write('NOTMYCALL.yml', config);
    expect(notmycall('ci', '--strict', '--base', 'main')).toMatchObject({ status: 0, stderr: '' });
    repo.write('docs/specs/cart.md', `# Cart\n\n${line}\n`);
    expect(notmycall('ci', '--base', 'main').stdout).not.toContain(text('cli.undocumented'));
  });
});
