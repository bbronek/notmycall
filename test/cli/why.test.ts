import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { renderDecision } from '../../src/decisions.js';
import { text } from '../../src/texts.js';
import { decision } from '../history/decision.js';
import { removeFolder } from '../remove-folder.js';
import { buildPackage, cliRepo } from './binary.js';

const fixture = (...path: string[]) => readFileSync(join(import.meta.dirname, '..', 'fixtures', ...path), 'utf8');

const guestCheckout = fixture('decisions', '2027-01-12-guest-checkout.md');
const searchEngine = renderDecision(decision('2027-01-15-search-engine', { question: 'Which search engine?' }));
const guestEmail = renderDecision(decision('2027-01-20-guest-email', { question: 'Do guests leave an email?' }));

const checkoutBlock =
  '2027-01-12-guest-checkout   decided by priya on 2027-01-12\n' +
  'Q: Should guests be able to check out without an account?\n' +
  'A: No, account required.\n' +
  'Note: B2B only, we need the VAT ID.\n';
const guestEmailBlock =
  '2027-01-20-guest-email   decided by priya on 2027-01-20\n' + 'Q: Do guests leave an email?\n' + 'A: Yes.\n';

describe('notmycall why', { timeout: 30_000 }, () => {
  const binary = buildPackage();
  let repo: ReturnType<typeof cliRepo> | undefined;
  let folder: string | undefined;

  afterEach(() => {
    repo?.remove();
    if (folder) removeFolder(folder);
    repo = folder = undefined;
  });

  function checkoutHistory() {
    const made = cliRepo(fixture('config', 'example.yml'));
    made.write('app/checkout/cart.rb', 'class Cart\nend\n');
    made.write('decisions/2027/2027-01-12-guest-checkout.md', guestCheckout);
    made.commit('Require an account at checkout');
    made.write('app/search/index.rb', 'class Search\nend\n');
    made.write('decisions/2027/2027-01-15-search-engine.md', searchEngine);
    made.commit('Search with Postgres');
    made.write('app/checkout/cart.rb', 'class Cart\n  GUEST_EMAIL = true\nend\n');
    made.write('decisions/2027/2027-01-20-guest-email.md', guestEmail);
    made.commit('Take an email from guests');
    const line = (rev: string, ids: string) => {
      const [sha = '', time = ''] = made.git('log', '-1', '--format=%H %at', rev).trim().split(' ');
      const day = new Date(Number(time) * 1000).toISOString().slice(0, 10);
      return `  ${sha.slice(0, 7)}  ${day}  Test  ${made.git('log', '-1', '--format=%s', rev).trim()}   (${ids})`;
    };
    return { made, line };
  }

  it('shows the decisions that cover a file, the commits behind its lines and the decisions they made', () => {
    const { made, line } = checkoutHistory();
    repo = made;

    expect(binary.run(made.root, ['why', 'app/checkout/cart.rb'])).toEqual({
      status: 0,
      stdout:
        `${text('cli.why_decisions', { path: 'app/checkout/cart.rb' })}\n\n${checkoutBlock}\n` +
        `${text('cli.why_commits', { path: 'app/checkout/cart.rb' })}\n` +
        `${line('HEAD', '2027-01-20-guest-email')}\n` +
        `${line('HEAD~2', '2027-01-12-guest-checkout')}\n\n` +
        `${text('cli.why_committed')}\n\n${guestEmailBlock}`,
      stderr: '',
    });
  });

  it('prints each path as JSON, and says when nothing covers a path or no commit changed it', () => {
    const { made } = checkoutHistory();
    repo = made;

    expect(binary.run(made.root, ['why', 'app/search/new.rb']).stdout).toBe(
      `${text('cli.why_none', { path: 'app/search/new.rb' })}\n\n` +
        `${text('cli.why_no_commits', { path: 'app/search/new.rb' })}\n`,
    );
    const run = binary.run(made.root, ['why', 'app/checkout', 'app/search/new.rb', '--json']);
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({
      status: 'found',
      paths: [
        {
          path: 'app/checkout',
          decisions: [
            expect.objectContaining({ id: '2027-01-12-guest-checkout', state: 'decided', decided_by: 'priya' }),
          ],
          commits: [
            expect.objectContaining({ subject: 'Take an email from guests', decisions: ['2027-01-20-guest-email'] }),
            expect.objectContaining({ subject: 'Require an account at checkout', author: 'Test' }),
          ],
          committed: [
            expect.objectContaining({ id: '2027-01-20-guest-email', file: 'decisions/2027/2027-01-20-guest-email.md' }),
          ],
          git: true,
        },
        { path: 'app/search/new.rb', decisions: [], commits: [], committed: [], git: true },
      ],
      next: text('next.found'),
    });
  });

  it('shows the note a person added under their answer, with control characters as text', () => {
    folder = mkdtempSync(join(tmpdir(), 'notmycall-'));
    mkdirSync(join(folder, 'decisions'));
    const note = 'Business customers only.\nWe need the \u001b[31mVAT ID.';
    const noted = decision('2027-01-12-guest-checkout', { question: 'Guest checkout?', paths: ['app/cart.rb'], note });
    writeFileSync(join(folder, 'decisions', '2027-01-12-guest-checkout.md'), renderDecision(noted));

    const block =
      '2027-01-12-guest-checkout   decided by priya on 2027-01-12\n' +
      'Q: Guest checkout?\nA: Yes.\nNote: Business customers only.\n     We need the \\u001b[31mVAT ID.\n';
    expect(binary.run(folder, ['why', 'app/cart.rb']).stdout).toContain(`\n\n${block}\n`);
    expect(binary.run(folder, ['log', '2027-01-12-guest-checkout']).stdout).toContain(block);
  });

  it('passes on what git says when it cannot read the history', () => {
    const { made } = checkoutHistory();
    repo = made;
    const sha = made.git('rev-parse', 'HEAD~1').trim();
    rmSync(join(made.root, '.git', 'objects', sha.slice(0, 2), sha.slice(2)), { force: true });

    const { status, stderr } = binary.run(made.root, ['why', 'app/checkout/cart.rb']);

    expect(status).toBe(1);
    expect(stderr).toContain(sha);
    expect(stderr).not.toContain('TypeError');
  });

  it('shows the decisions that cover a path in a folder outside git', () => {
    folder = mkdtempSync(join(tmpdir(), 'notmycall-'));
    mkdirSync(join(folder, 'decisions'));
    writeFileSync(join(folder, 'decisions', '2027-01-12-guest-checkout.md'), guestCheckout);

    expect(binary.run(folder, ['why', 'app/checkout'])).toEqual({
      status: 0,
      stdout: `${text('cli.why_decisions', { path: 'app/checkout' })}\n\n${checkoutBlock}\n${text('cli.why_no_git')}\n`,
      stderr: '',
    });
  });

  it('shows the ADRs and specs that name the path, in why and in log', () => {
    const config = fixture('config', 'example.yml');
    repo = cliRepo(`${config}\nsources:\n  adrs: [docs/adr/*.md]\n  specs: [specs/*.md]\n`);
    repo.write(
      'docs/adr/0004-serve-rest.md',
      '# 4. Serve REST\n\nDate: 2026-02-03\n\n## Status\n\nAccepted\n\nAmended by [9. Add pages](0009.md)\n\n' +
        '## Decision\n\nControllers live in `app/api/`.\n',
    );
    repo.write('specs/export.md', '# Export\n\n## Format\n\nThe export is a CSV\u001b[31m file.\n');
    const adr =
      'docs/adr/0004-serve-rest.md:11   ADR   accepted   2026-02-03\nServe REST > Decision\n' +
      'Amended by 9. Add pages\nControllers live in `app/api/`.\n';

    const why = binary.run(repo.root, ['why', 'app/api/orders.rb']);
    const { paths } = JSON.parse(binary.run(repo.root, ['why', 'app/api/orders.rb', '--json']).stdout);
    const log = binary.run(repo.root, ['log', 'export format']);

    expect(why.stdout).toContain(`${text('cli.why_sources', { path: 'app/api/orders.rb' })}\n\n${adr}`);
    expect(paths[0].sources).toMatchObject([{ source: 'adr', line: 11, amended_by: '9. Add pages' }]);
    expect(log).toMatchObject({ status: 0, stdout: expect.stringMatching(/^specs\/export\.md:5   spec\nExport > Format\n/) });
    expect(log.stdout).not.toContain('\u001b');
  });

  it('shows every question and answer that completes a spec', () => {
    repo = cliRepo(fixture('config', 'example.yml'));
    repo.write('docs/specs/returns.md', '# Returns\n\n## Fees\n\nTBD\n');
    const origin = 'docs/specs/returns.md#fees';
    const ask = (title: string, question: string, ...more: string[]) =>
      binary.run(repo!.root, ['ask', question, '--title', title, '--origin', origin, '--confirm-new', ...more]);
    ask('return fee', 'Who pays the return label?', '--recommend', 'The customer');
    ask('late fee', 'Is there a fee after thirty days?');

    const { stdout } = binary.run(repo.root, ['why', 'docs/specs/returns.md']);
    const { paths } = JSON.parse(binary.run(repo.root, ['why', 'docs/specs', '--json']).stdout);

    expect(stdout).toContain(`Q: Who pays the return label?\nA: The customer\n${text('cli.origin', { origin })}\n`);
    expect(stdout).toContain(text('cli.why_questions', { path: 'docs/specs/returns.md' }));
    expect(stdout).toContain('Q: Is there a fee after thirty days?\n');
    expect(paths[0]).toMatchObject({ decisions: [{ origin }], questions: [{ state: 'open', origin }] });
    expect(binary.run(repo.root, ['inbox', '--as', 'alex']).stdout).toContain(text('cli.origin', { origin }));
  });
});
