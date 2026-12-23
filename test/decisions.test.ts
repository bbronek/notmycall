import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { DecisionLog, parseDecision, renderDecision } from '../src/decisions.js';
import { DEFAULTS } from '../src/defaults.js';
import { findRelated } from '../src/search.js';
import { stateDir } from '../src/state.js';
import { text } from '../src/texts.js';
import { NotMyCallError } from '../src/types.js';
import type { Decision } from '../src/types.js';
import { decisionFile } from './engine/repo.js';
import { createRepo } from './git-repo.js';
import { removeFolder } from './remove-folder.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

const FIXTURES = resolve(import.meta.dirname, 'fixtures', 'decisions');
const fixture = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');

const GUEST_CHECKOUT: Decision = {
  id: '2027-01-12-guest-checkout',
  status: 'decided',
  question: 'Should guests be able to check out without an account?',
  decision: 'No, account required.',
  note: 'B2B only, we need the VAT ID.',
  decidedBy: 'priya',
  decidedAt: '2027-01-12T10:24:10Z',
  via: 'slack-reaction',
  evidence: 'https://acme.slack.com/archives/C0123456789/p1799748581000100',
  kind: 'scope',
  areas: ['checkout'],
  paths: ['app/checkout/cart.rb'],
  priority: 'can-wait',
  askedBy: 'claude-code',
  askedAt: '2027-01-12T10:09:41Z',
  options: ['Yes, email only', 'No, account required'],
  chosen: 1,
  assumed: 0,
  overturned: true,
  followUp: 'open',
  context: 'The cart requires a signed-in user today. Guest checkout would need an email-only order.',
};

const ASSUMED: Decision = {
  id: '2027-01-12-guest-checkout',
  status: 'assumed',
  title: 'Guest checkout',
  question: 'Should guests be able to check out without an account?',
  decision: 'Yes, email only',
  decidedBy: 'agent',
  decidedAt: '2027-01-12T10:09:41Z',
  via: 'agent',
  awaiting: 'priya',
  askedAt: '2027-01-12T10:09:41Z',
  options: ['Yes, email only', 'No, account required'],
  assumed: 0,
};

const FILE = 'decisions/2027/01/2027-01-12-guest-checkout.md';
const MODIFIED = new Date('2027-02-01T08:00:00Z');

const SEARCH_ENGINE: Decision = {
  id: '2027-01-05-search-engine',
  status: 'superseded',
  question: 'Which search engine do we use?',
  decision: 'Postgres full-text search.',
  decidedBy: 'priya',
  decidedAt: '2027-01-05T09:30:00Z',
  via: 'inbox',
  kind: 'dependencies',
  priority: 'can-wait',
  askedBy: 'dev-1',
  askedAt: '2027-01-05T09:00:00Z',
  supersededBy: '2027-02-01-search-engine',
};

const STAGING_BANNER: Decision = {
  id: '2027-01-20-staging-banner',
  status: 'assumed',
  title: 'Staging banner',
  question: 'Show a banner on the staging site?',
  decision: 'Yes, a yellow bar at the top',
  decidedBy: 'agent',
  decidedAt: '2027-01-20T14:00:00Z',
  via: 'agent',
  areas: ['web'],
  priority: 'fyi',
  askedBy: 'dev-2',
  askedAt: '2027-01-20T14:00:00Z',
};

const COMPACTED = new Date('2027-05-01T12:00:00Z');

const RETRIES = '2027-03-02-webhook-retries';
const AGENT_ANSWER: Decision = {
  id: RETRIES,
  status: 'assumed',
  question: 'Retry failed webhooks three or five times?',
  decision: 'Three',
  decidedBy: 'cto',
  accountable: 'priya',
  assumedBy: 'cto',
  reason: 'The provider deduplicates deliveries for 24 hours, so a third retry is enough.',
  confidence: 0.85,
  model: 'frontier-model-2',
  decidedAt: '2027-03-02T10:14:03Z',
  via: 'agent-decider',
  awaiting: 'priya',
  options: ['Three', 'Five'],
  assumed: 0,
};

const LATER_KEYS = ['x-ticket'];
const frontmatterOf = (markdown: string) => parse(markdown.split('---\n')[1]!) as Record<string, unknown>;

describe('renderDecision', () => {
  it('writes the frontmatter as the record and a body for people', () => {
    expect(renderDecision(GUEST_CHECKOUT)).toBe(fixture('2027-01-12-guest-checkout.md'));
  });

  it("writes and parses back an agent's answer with its owner, reason, confidence and model", () => {
    const markdown = renderDecision(AGENT_ANSWER);

    expect(frontmatterOf(markdown)).toMatchObject({
      decided_by: 'cto',
      accountable: 'priya',
      assumed_by: 'cto',
      reason: AGENT_ANSWER.reason,
      confidence: 0.85,
      model: 'frontier-model-2',
    });
    expect(markdown.split('---\n')[2]).toBe(
      '\n# Retry failed webhooks three or five times?\n\n' +
        '**Decision:** Three\n' +
        'Answered by cto for priya, confidence 0.85. Waiting for priya to confirm.\n\n' +
        '## Options\n\n' +
        '1. Three (cto answered this)\n' +
        '2. Five\n\n' +
        '## Reason from cto\n\n' +
        'The provider deduplicates deliveries for 24 hours, so a third retry is enough.\n',
    );
    const file = `decisions/2027/03/${RETRIES}.md`;
    expect(parseDecision(markdown, file, MODIFIED)).toEqual({ ...AGENT_ANSWER, file });
  });

  it('keeps text that looks like YAML or a file boundary inside its field', () => {
    const tricky: Decision = {
      ...ASSUMED,
      question: 'status: decided\n---\nid: ../../etc/passwd',
      decision: '"quoted" and \'single\' # not a comment',
      context: '---\nvia: slack-reaction\n...\n- [list]\n{ map: 1 }',
      options: ['- dash', ': colon', '*alias'],
    };
    expect(parseDecision(renderDecision(tricky), FILE, MODIFIED)).toEqual({ ...tricky, file: FILE });
  });
});

describe('parseDecision', () => {
  it('writes back the frontmatter keys it does not know, after the ones it knows and in their order', () => {
    const read = parseDecision(fixture(`${RETRIES}.md`), `decisions/${RETRIES}.md`, MODIFIED);
    const fields = frontmatterOf(renderDecision(read!));
    expect(Object.keys(fields).slice(-LATER_KEYS.length)).toEqual(LATER_KEYS);
    expect(fields).toMatchObject({ assumed_by: 'cto', confidence: 0.85, model: 'frontier-model-2' });
    expect(fields['x-ticket']).toBe('PAY-118');
  });

  it('reads a file with Windows line endings', () => {
    const markdown = fixture('2027-01-12-guest-checkout.md').replaceAll('\n', '\r\n');
    expect(parseDecision(markdown, FILE, MODIFIED)).toEqual({ ...GUEST_CHECKOUT, file: FILE });
  });

  it.each([
    ['no frontmatter', '# Decisions\n\nEach file here is one decision.\n'],
    ['frontmatter without a decision', '---\nquestion: Which database?\n---\n'],
    ['frontmatter that is not a map', '---\n- question\n- decision\n---\n'],
    ['invalid YAML', '---\nquestion: [unclosed\ndecision: x\n---\n'],
    ['a horizontal rule below the first line', 'Notes\n---\nquestion: q\ndecision: d\n---\n'],
  ])('is not a decision with %s', (_, markdown) => {
    expect(parseDecision(markdown, 'decisions/notes.md', MODIFIED)).toBeUndefined();
  });

  it('takes the id from the file name, whatever the frontmatter says', () => {
    const copy = fixture('2027-01-12-guest-checkout.md');
    expect(parseDecision(copy, 'decisions/2027-02-01-copy.md', MODIFIED)?.id).toBe('2027-02-01-copy');
    const outside = '---\nid: ../../outside\nquestion: Which database?\ndecision: Postgres\n---\n';
    expect(parseDecision(outside, 'decisions/database.md', MODIFIED)?.id).toBe('database');
  });

  it('reads a question or decision that YAML takes for a number or a boolean as text', () => {
    const numbers = '---\nquestion: 404\ndecision: 3\n---\n';
    expect(parseDecision(numbers, 'decisions/retries.md', MODIFIED)).toMatchObject({ question: '404', decision: '3' });
    const boolean = '---\nquestion: Ship it?\ndecision: true\n---\n';
    expect(parseDecision(boolean, 'decisions/ship.md', MODIFIED)?.decision).toBe('true');
  });

  it('keeps the digits of a question or decision that YAML takes for a number', () => {
    const answer = (written: string) =>
      parseDecision(`---\nquestion: 007\ndecision: ${written}\n---\n`, 'decisions/node.md', MODIFIED);
    for (const written of ['3.10', '14.90', '0022', '1e3', '12345678901234567890']) {
      expect(answer(written)).toMatchObject({ question: '007', decision: written });
    }
  });

  it('ignores a field of the wrong type and keeps the rest', () => {
    const markdown =
      '---\nquestion: Which database?\ndecision: Postgres\n' +
      'status: done\nareas: data\nchosen_option: 0\nkind: data\n---\n';
    expect(parseDecision(markdown, 'decisions/database.md', MODIFIED)).toEqual({
      id: 'database',
      status: 'decided',
      question: 'Which database?',
      decision: 'Postgres',
      kind: 'data',
      decidedBy: 'unknown',
      decidedAt: MODIFIED.toISOString(),
      via: 'file',
      file: 'decisions/database.md',
    });
  });
});

describe('DecisionLog', () => {
  let root: string;
  let state: string;
  let log: DecisionLog;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'notmycall-'));
    state = mkdtempSync(join(tmpdir(), 'notmycall-state-'));
    log = new DecisionLog(root, state);
  });
  afterEach(() => {
    removeFolder(root);
    removeFolder(state);
  });

  function handWrite(name: string, markdown: string) {
    const file = join(root, 'decisions', name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, markdown);
    utimesSync(file, MODIFIED, MODIFIED);
  }

  it('replaces a decision in place and leaves no temporary file', () => {
    log.write(ASSUMED);
    log.write(GUEST_CHECKOUT);
    expect(readdirSync(join(root, 'decisions', '2027', '01'))).toEqual(['2027-01-12-guest-checkout.md']);
    expect(log.get(GUEST_CHECKOUT.id)?.status).toBe('decided');
  });

  it.each(['decisions', 'decisions/2027', 'decisions/archive'])(
    'writes and deletes nothing when %s is a link out of the repo',
    (link) => {
      const outside = join(state, 'outside');
      const superseded = renderDecision({ ...GUEST_CHECKOUT, status: 'superseded' });
      mkdirSync(outside);
      writeFileSync(join(outside, '2026-01-12-old.md'), superseded);
      mkdirSync(dirname(join(root, link)), { recursive: true });
      symlinkSync(outside, join(root, link), 'junction');
      const refusal = text('error.link_out', { path: join(root, link), root });

      expect(() => log.write(GUEST_CHECKOUT)).toThrow(refusal);
      expect(() => log.makeId(GUEST_CHECKOUT, MODIFIED, () => true)).toThrow(refusal);
      expect(() => log.compact(COMPACTED)).toThrow(refusal);
      expect(readdirSync(outside)).toEqual(['2026-01-12-old.md']);
    },
  );

  it('follows a link that stays in the repo', () => {
    mkdirSync(join(root, 'docs'));
    symlinkSync(join(root, 'docs'), join(root, 'decisions'), 'junction');

    log.write(GUEST_CHECKOUT);

    expect(existsSync(join(root, 'docs', '2027', '01', '2027-01-12-guest-checkout.md'))).toBe(true);
  });

  it('waits for a file that another program briefly holds open on Windows', () => {
    log.write(ASSUMED);
    const locked = Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    vi.mocked(renameSync)
      .mockImplementationOnce(() => {
        throw locked;
      })
      .mockImplementationOnce(() => {
        throw locked;
      });
    log.write(GUEST_CHECKOUT);
    expect(log.get(GUEST_CHECKOUT.id)?.status).toBe('decided');
  });

  it('gives up on a file that stays locked and leaves no temporary file', () => {
    log.write(ASSUMED);
    vi.mocked(renameSync).mockImplementation(() => {
      throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' });
    });
    try {
      expect(() => log.write(GUEST_CHECKOUT)).toThrow('resource busy or locked');
    } finally {
      vi.mocked(renameSync).mockRestore();
    }
    expect(readdirSync(join(root, 'decisions', '2027', '01'))).toEqual(['2027-01-12-guest-checkout.md']);
    expect(log.get(GUEST_CHECKOUT.id)?.status).toBe('assumed');
  });

  it('keeps a frontmatter key a later release wrote when the decision is answered', () => {
    handWrite(`${RETRIES}.md`, fixture(`${RETRIES}.md`));
    const answered: Decision = {
      id: RETRIES,
      status: 'decided',
      question: 'Retry failed webhooks three or five times?',
      decision: 'Five',
      options: ['Three', 'Five'],
      chosen: 1,
      assumed: 0,
      overturned: true,
      followUp: 'open',
      decidedBy: 'alex',
      decidedAt: '2027-03-02T11:00:00Z',
      via: 'inbox',
    };
    log.write(answered);
    log.write({ ...log.get(RETRIES)!, followUp: 'done' });

    const fields = frontmatterOf(readFileSync(join(root, 'decisions', `${RETRIES}.md`), 'utf8'));
    expect(fields).toMatchObject({ status: 'decided', decided_by: 'alex', follow_up: 'done', 'x-ticket': 'PAY-118' });
    expect(Object.keys(fields).slice(-LATER_KEYS.length)).toEqual(LATER_KEYS);
  });

  it('counts a hand-written file with only a question and a decision, with the defaults', () => {
    handWrite('search-engine.md', fixture('search-engine.md'));
    expect(log.list()).toEqual([
      {
        id: 'search-engine',
        status: 'decided',
        question: 'Which search engine do we use?',
        decision: 'Postgres full-text search until we pass a million rows.',
        decidedBy: 'unknown',
        decidedAt: '2027-02-01T08:00:00.000Z',
        via: 'file',
        file: 'decisions/search-engine.md',
      },
    ]);
  });

  it('files a new decision under the folders of its year and month and still finds flat files', () => {
    handWrite('search-engine.md', fixture('search-engine.md'));
    handWrite('checkout/2027-01-20-cart-limit.md', '---\nquestion: How many items fit in a cart?\ndecision: 50\n---\n');
    log.write(GUEST_CHECKOUT);
    log.write({ ...GUEST_CHECKOUT, id: 'pricing' });

    expect(log.list().map(({ id, file }) => [id, file])).toEqual([
      ['2027-01-12-guest-checkout', FILE],
      ['2027-01-20-cart-limit', 'decisions/checkout/2027-01-20-cart-limit.md'],
      ['pricing', 'decisions/pricing.md'],
      ['search-engine', 'decisions/search-engine.md'],
    ]);
    expect(log.get('2027-01-20-cart-limit')?.decision).toBe('50');

    log.write({ ...log.get('2027-01-20-cart-limit')!, decision: '100' });
    expect(readFileSync(join(root, 'decisions', 'checkout', '2027-01-20-cart-limit.md'), 'utf8')).toContain('100');
    expect(existsSync(join(root, 'decisions', '2027', '01', '2027-01-20-cart-limit.md'))).toBe(false);
    const cart = { title: 'cart limit', question: 'How many items fit in a cart?' };
    expect(log.makeId(cart, new Date('2027-01-20T09:00:00Z'), () => true)).toBe('2027-01-20-cart-limit-2');
  });

  it('finds an archived decision by id, by search and in the list', () => {
    handWrite('archive/2027.md', fixture('archive/2027.md'));
    handWrite('archive/cache-store.md', '---\nquestion: Which cache store do we use?\ndecision: Redis\n---\n');
    log.write(GUEST_CHECKOUT);
    const archive = 'decisions/archive/2027.md';

    expect(log.list().map(({ id, file }) => [id, file])).toEqual([
      [SEARCH_ENGINE.id, archive],
      [GUEST_CHECKOUT.id, FILE],
      [STAGING_BANNER.id, archive],
      ['cache-store', 'decisions/archive/cache-store.md'],
    ]);
    expect(log.get(SEARCH_ENGINE.id)).toEqual({ ...SEARCH_ENGINE, file: archive });
    const query = { text: 'staging banner', minSharedTokens: 1, now: MODIFIED };
    expect(findRelated(log.list(), query, 5).map(({ id }) => id)).toEqual([STAGING_BANNER.id]);
    const banner = { title: 'staging banner', question: STAGING_BANNER.question };
    expect(log.makeId(banner, new Date(STAGING_BANNER.askedAt!), () => true)).toBe(`${STAGING_BANNER.id}-2`);
    expect(log.write({ ...ASSUMED, id: STAGING_BANNER.id }, { exclusive: true })).toBeUndefined();
  });

  it('keeps the digits of an archived decision that YAML takes for a number', () => {
    handWrite(
      'archive/2027.md',
      '---\narchive: 2027\ndecisions:\n  - id: 2027-01-05-python\n    question: Which Python?\n    decision: 3.10\n---\n',
    );
    expect(log.get('2027-01-05-python')?.decision).toBe('3.10');
  });

  it('reads an archived decision over its copy when both stand at the same point', () => {
    handWrite('archive/2027.md', fixture('archive/2027.md'));
    const banner = log.get(STAGING_BANNER.id)!;
    new DecisionLog(mkdtempSync(join(tmpdir(), 'notmycall-')), state).write({ ...banner, decision: 'No banner' });
    expect(log.get(banner.id)).toMatchObject({ decision: 'Yes, a yellow bar at the top', file: banner.file });
    expect(log.list().filter(({ id }) => id === banner.id)).toHaveLength(1);
  });

  it('compacts superseded and old fyi decisions once, and a second run moves nothing', () => {
    log.write(SEARCH_ENGINE);
    const banner = renderDecision(STAGING_BANNER);
    handWrite(`2027/01/${STAGING_BANNER.id}.md`, banner.replace('\n---\n\n', '\nx-ticket: OPS-7\n---\n\n'));
    const kept = [
      { ...STAGING_BANNER, id: '2027-03-01-recent-fyi', decidedAt: '2027-03-01T10:00:00Z' },
      { ...STAGING_BANNER, id: '2027-01-21-fyi-awaiting', awaiting: 'priya' },
      { ...STAGING_BANNER, id: '2027-01-22-fyi-follow-up', status: 'decided', followUp: 'open' },
      { ...GUEST_CHECKOUT, followUp: 'done' },
    ] satisfies Decision[];
    for (const decision of kept) log.write(decision);
    const archive = 'decisions/archive/2027.md';

    expect(log.compact(COMPACTED).map(({ id, file }) => [id, file])).toEqual([
      [SEARCH_ENGINE.id, archive],
      [STAGING_BANNER.id, archive],
    ]);

    expect(readFileSync(join(root, archive), 'utf8')).toBe(fixture('archive/2027.md'));
    for (const { id } of kept) expect(existsSync(join(root, decisionFile(id)))).toBe(true);
    for (const { id } of [SEARCH_ENGINE, STAGING_BANNER]) expect(existsSync(join(root, decisionFile(id)))).toBe(false);
    expect(readdirSync(join(state, 'decisions')).sort()).toEqual(kept.map(({ id }) => `${id}.md`).sort());
    expect(log.get(SEARCH_ENGINE.id)).toEqual({ ...SEARCH_ENGINE, file: archive });
    expect(log.list()).toHaveLength(kept.length + 2);
    expect(log.compact(COMPACTED)).toEqual([]);
    expect(readFileSync(join(root, archive), 'utf8')).toBe(fixture('archive/2027.md'));
  });

  it.each([
    ['an id with other characters', '0001_Use_Redis.md', '2027-01-05T09:30:00Z'],
    ['no year in its name or its date', 'queue.md', '24/11/2025'],
  ])('leaves a decision with %s where it is, since no archive can hold it', (_, name, decidedAt) => {
    const markdown =
      '---\nstatus: superseded\nquestion: Which queue do we use?\ndecision: Redis\n' + `decided_at: ${decidedAt}\n---\n`;
    handWrite(name, markdown);
    const before = log.list();

    expect(log.compact(COMPACTED)).toEqual([]);

    expect(readFileSync(join(root, 'decisions', name), 'utf8')).toBe(markdown);
    expect(log.list()).toEqual(before);
  });

  it('leaves a file whose text a person wrote or added to where it is, and archives the others', () => {
    const bare = '---\nstatus: superseded\nquestion: Which queue do we use?\ndecision: Redis\n---\n';
    const context = '\n# Use Redis\n\nWe already run Redis for sessions.\n';
    handWrite('2027-01-02-queue.md', bare);
    handWrite('2027-01-03-queue-record.md', bare + context);
    log.write(SEARCH_ENGINE);
    log.write({ ...SEARCH_ENGINE, id: '2027-01-06-search-engine' });
    const added = join(root, decisionFile('2027-01-06-search-engine'));
    writeFileSync(added, `${readFileSync(added, 'utf8')}\nWe measured both for a week.\n`);

    const archived = log.compact(COMPACTED).map(({ id }) => id);
    expect(archived.sort()).toEqual(['2027-01-02-queue', SEARCH_ENGINE.id]);

    expect(readFileSync(join(root, 'decisions', '2027-01-03-queue-record.md'), 'utf8')).toBe(bare + context);
    expect(readFileSync(added, 'utf8')).toContain('We measured both for a week.');
  });

  it.each([
    ['a decision', { ...GUEST_CHECKOUT, followUp: 'done' }],
    ['an assumption', { ...ASSUMED, awaiting: undefined }],
    ['the answer of an agent', AGENT_ANSWER],
  ] satisfies [string, Decision][])('archives %s that was replaced later, with Windows line endings too', (_, written) => {
    log.write(written);
    const file = join(root, decisionFile(written.id));
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll('\n', '\r\n'));
    log.supersede(written.id, '2027-04-01-newer');

    expect(log.compact(COMPACTED).map(({ id }) => id)).toEqual([written.id]);
  });

  it('refuses to compact into an archive it cannot read, and leaves every file as it was', () => {
    const conflict = fixture('archive/2027.md').replace('decisions:\n', '<<<<<<< HEAD\ndecisions:\n');
    handWrite('archive/2027.md', conflict);
    log.write(SEARCH_ENGINE);

    expect(() => log.compact(COMPACTED)).toThrow(
      new NotMyCallError(text('error.archive_unreadable', { file: 'decisions/archive/2027.md' })),
    );

    expect(readFileSync(join(root, 'decisions', 'archive', '2027.md'), 'utf8')).toBe(conflict);
    expect(existsSync(join(root, decisionFile(SEARCH_ENGINE.id)))).toBe(true);
  });

  it('keeps an archived record that it cannot read as a decision when it writes the archive again', () => {
    const unread = { id: '0001_Use_Redis', question: 'Which queue do we use?', decision: 'Redis' };
    handWrite(
      'archive/2027.md',
      `---\narchive: 2027\ndecisions:\n  - id: ${unread.id}\n    question: ${unread.question}\n    decision: Redis\n---\n`,
    );
    log.write(SEARCH_ENGINE);
    const archived = () =>
      frontmatterOf(readFileSync(join(root, 'decisions', 'archive', '2027.md'), 'utf8')).decisions as unknown[];

    log.compact(COMPACTED);
    expect(archived()).toEqual([expect.objectContaining({ id: SEARCH_ENGINE.id }), unread]);

    log.supersede(SEARCH_ENGINE.id, '2027-06-01-search-engine');
    expect(archived()).toEqual([unread]);
  });

  it('waits for another compact to finish, and takes over a claim it left behind', () => {
    log.write(SEARCH_ENGINE);
    const claim = join(state, 'compact.claim');
    writeFileSync(claim, COMPACTED.toISOString());
    expect(() => log.compact(COMPACTED)).toThrow(NotMyCallError);
    expect(log.get(SEARCH_ENGINE.id)?.file).toBe(`decisions/2027/01/${SEARCH_ENGINE.id}.md`);

    const later = new Date(COMPACTED.getTime() + DEFAULTS.files.claimStaleMs);
    expect(log.compact(later).map(({ id }) => id)).toEqual([SEARCH_ENGINE.id]);
    expect(existsSync(claim)).toBe(false);
  });

  it('restores an archived fyi decision to its own file when someone overturns it', () => {
    handWrite('archive/2027.md', fixture('archive/2027.md'));
    const overturned: Decision = {
      ...STAGING_BANNER,
      status: 'decided',
      decision: 'No banner',
      overturned: true,
      followUp: 'open',
      decidedBy: 'priya',
      decidedAt: '2027-05-02T09:00:00Z',
      via: 'inbox',
    };
    const own = `decisions/2027/01/${STAGING_BANNER.id}.md`;

    expect(log.write(overturned).file).toBe(own);

    expect(log.get(STAGING_BANNER.id)).toMatchObject({ decision: 'No banner', file: own });
    expect(frontmatterOf(readFileSync(join(root, own), 'utf8'))).toMatchObject({ 'x-ticket': 'OPS-7' });
    const archive = readFileSync(join(root, 'decisions', 'archive', '2027.md'), 'utf8');
    expect(archive).not.toContain(STAGING_BANNER.id);
    expect(log.list().map(({ id, file }) => [id, file])).toEqual([
      [SEARCH_ENGINE.id, 'decisions/archive/2027.md'],
      [STAGING_BANNER.id, own],
    ]);

    const replaced = log.supersede(SEARCH_ENGINE.id, '2027-06-01-search-engine');
    expect(replaced.file).toBe(`decisions/2027/01/${SEARCH_ENGINE.id}.md`);
    expect(log.get(SEARCH_ENGINE.id)).toEqual(replaced);
    expect(existsSync(join(root, 'decisions', 'archive', '2027.md'))).toBe(false);
  });

  it.each(['../outside', 'a/b', '..', '', '-leading-dash', 'Upper-case', 'c:\\windows'])(
    'refuses the id %j instead of leaving the decisions directory',
    (id) => {
      const refusal = `The decision id ${id} is not valid.`;
      expect(() => log.get(id)).toThrow(NotMyCallError);
      expect(() => log.get(id)).toThrow(refusal);
      expect(() => log.write({ ...GUEST_CHECKOUT, id })).toThrow(refusal);
      expect(() => log.supersede(GUEST_CHECKOUT.id, id)).toThrow(refusal);
      expect(readdirSync(root)).toEqual([]);
    },
  );

  it('marks a decision superseded by a newer one and keeps it for history', () => {
    log.write(GUEST_CHECKOUT);
    const superseded = log.supersede(GUEST_CHECKOUT.id, '2027-03-02-guest-checkout');
    const expected = { ...GUEST_CHECKOUT, status: 'superseded', supersededBy: '2027-03-02-guest-checkout', file: FILE };
    expect(superseded).toEqual(expected);
    expect(log.get(GUEST_CHECKOUT.id)).toEqual(expected);
  });

  it('supersedes a hand-written decision without touching its body', () => {
    handWrite('search-engine.md', '---\n# chosen in the March review\n' + fixture('search-engine.md').slice(4));
    log.supersede('search-engine', '2027-03-02-search-engine');
    expect(readFileSync(join(root, 'decisions', 'search-engine.md'), 'utf8')).toBe(
      '---\n' +
        '# chosen in the March review\n' +
        'question: Which search engine do we use?\n' +
        'decision: Postgres full-text search until we pass a million rows.\n' +
        'status: superseded\n' +
        'superseded_by: 2027-03-02-search-engine\n' +
        '---\n\n' +
        'We looked at Elasticsearch and Meilisearch. Both mean another service to run.\n',
    );
  });

  it('keeps the Windows line endings of a file it supersedes', () => {
    handWrite('search-engine.md', fixture('search-engine.md').replaceAll('\n', '\r\n'));
    log.supersede('search-engine', '2027-03-02-search-engine');
    const markdown = readFileSync(join(root, 'decisions', 'search-engine.md'), 'utf8');
    expect(markdown).toContain('superseded_by: 2027-03-02-search-engine\r\n');
    expect(markdown).not.toMatch(/[^\r]\n/);
  });

  it('refuses to supersede a markdown file that is not a decision, and leaves it as it was', () => {
    handWrite('notes.md', '# Notes\n');
    expect(() => log.supersede('notes', '2027-03-02-guest-checkout')).toThrow(
      'There is no decision notes: decisions/notes.md is missing or is not a decision file.',
    );
    expect(readFileSync(join(root, 'decisions', 'notes.md'), 'utf8')).toBe('# Notes\n');
  });
});

describe('DecisionLog across worktrees', () => {
  let root: string;
  let elsewhere: string;
  let state: string;
  let log: DecisionLog;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'notmycall-'));
    elsewhere = mkdtempSync(join(tmpdir(), 'notmycall-'));
    state = mkdtempSync(join(tmpdir(), 'notmycall-state-'));
    log = new DecisionLog(root, state);
  });
  afterEach(() => {
    for (const dir of [root, elsewhere, state]) removeFolder(dir);
  });

  // Git exports GIT_DIR to hooks and rebase --exec; inherited, it would resolve the temporary repository's state
  // directory to the repository under test.
  beforeAll(() => {
    for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) vi.stubEnv(name, undefined);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it('finds a decision recorded in one worktree from a second worktree of the same clone', async () => {
    const repo = createRepo();
    try {
      repo.commit('initial');
      const first = repo.git('rev-parse', '--show-toplevel').trim();
      repo.git('worktree', 'add', '--quiet', '--detach', 'second');
      const second = join(first, 'second');
      new DecisionLog(first, await stateDir(first)).write(GUEST_CHECKOUT);

      const other = new DecisionLog(second, await stateDir(second));
      expect(existsSync(join(second, FILE))).toBe(false);
      expect(other.get(GUEST_CHECKOUT.id)).toEqual({ ...GUEST_CHECKOUT, file: FILE });
      expect(other.list()).toEqual([{ ...GUEST_CHECKOUT, file: FILE }]);
    } finally {
      repo.remove();
    }
  });

  it('copies every write and supersede into the state directory', () => {
    log.write(GUEST_CHECKOUT);
    const copy = join(state, 'decisions', '2027-01-12-guest-checkout.md');
    expect(readFileSync(copy, 'utf8')).toBe(readFileSync(join(root, FILE), 'utf8'));
    log.supersede(GUEST_CHECKOUT.id, '2027-03-02-guest-checkout');
    expect(readFileSync(copy, 'utf8')).toBe(readFileSync(join(root, FILE), 'utf8'));
  });

  it('reads the file in the repo before the copy', () => {
    log.write(GUEST_CHECKOUT);
    writeFileSync(join(root, FILE), renderDecision({ ...GUEST_CHECKOUT, decision: 'Yes, email only' }));
    expect(log.get(GUEST_CHECKOUT.id)?.decision).toBe('Yes, email only');
    expect(log.list().map((decision) => decision.decision)).toEqual(['Yes, email only']);
  });

  it('shows an answer and a supersede recorded in another worktree over its own older file', () => {
    const other = new DecisionLog(elsewhere, state);
    log.write(ASSUMED);
    other.write({ ...ASSUMED, status: 'decided', decision: 'No, account required', decidedBy: 'priya', via: 'inbox' });
    expect(log.get(ASSUMED.id)).toMatchObject({ status: 'decided', decision: 'No, account required' });
    expect(log.list().map((decision) => decision.status)).toEqual(['decided']);
    other.supersede(ASSUMED.id, '2027-03-02-guest-checkout');
    expect(log.get(ASSUMED.id)).toMatchObject({ status: 'superseded', supersededBy: '2027-03-02-guest-checkout' });
  });

  it('writes a new decision into this worktree only while the clone has no other, or once it adopts it', async () => {
    const repo = createRepo();
    try {
      repo.commit('initial');
      const main = repo.git('rev-parse', '--show-toplevel').trim();
      new DecisionLog(main, await stateDir(main)).write(ASSUMED);
      expect(existsSync(join(main, FILE))).toBe(true);
      repo.git('worktree', 'add', '--quiet', '--detach', 'second');
      const second = join(main, 'second');
      const other = new DecisionLog(second, await stateDir(second));
      const trial = { ...GUEST_CHECKOUT, id: '2027-01-13-trial-length' };

      other.write(trial);

      expect(existsSync(join(second, 'decisions'))).toBe(false);
      expect(existsSync(join(main, 'decisions', `${trial.id}.md`))).toBe(false);
      other.adopt(trial.id);
      expect(readFileSync(join(second, decisionFile(trial.id)), 'utf8')).toBe(renderDecision(trial));
    } finally {
      repo.remove();
    }
  });

  it('brings its own older file up to date when it reads an answer recorded in another worktree', async () => {
    const repo = createRepo();
    try {
      repo.commit('initial');
      const main = repo.git('rev-parse', '--show-toplevel').trim();
      const own = new DecisionLog(main, await stateDir(main));
      own.write(ASSUMED);
      repo.git('worktree', 'add', '--quiet', '--detach', 'second');
      const second = join(main, 'second');
      new DecisionLog(second, await stateDir(second)).write(GUEST_CHECKOUT);
      expect(existsSync(join(second, 'decisions'))).toBe(false);
      expect(readFileSync(join(main, FILE), 'utf8')).toBe(renderDecision(ASSUMED));

      expect(own.list()).toEqual([{ ...GUEST_CHECKOUT, file: FILE }]);

      expect(readFileSync(join(main, FILE), 'utf8')).toBe(fixture('2027-01-12-guest-checkout.md'));
    } finally {
      repo.remove();
    }
  });

  it('does not create a decision over a hand-written file with the same id', () => {
    mkdirSync(join(root, 'decisions', '2027', '01'), { recursive: true });
    const markdown = fixture('search-engine.md');
    writeFileSync(join(root, FILE), markdown);
    expect(log.write(ASSUMED, { exclusive: true })).toBeUndefined();
    expect(readFileSync(join(root, FILE), 'utf8')).toBe(markdown);
    expect(existsSync(join(state, 'decisions'))).toBe(false);
  });

  it('does not bring back a compacted decision from the copy another worktree writes', () => {
    const other = new DecisionLog(elsewhere, state);
    log.write(SEARCH_ENGINE);
    other.write(SEARCH_ENGINE);
    log.compact(COMPACTED);

    other.write({ ...other.get(SEARCH_ENGINE.id)! });

    expect(log.list()).toEqual([{ ...SEARCH_ENGINE, file: 'decisions/archive/2027.md' }]);
    expect(existsSync(join(root, 'decisions', '2027'))).toBe(false);
  });

  it('does not reuse an id that another worktree already took', () => {
    new DecisionLog(elsewhere, state).write(ASSUMED);
    const source = { title: 'Guest checkout', question: ASSUMED.question };
    expect(log.makeId(source, new Date(ASSUMED.decidedAt), () => true)).toBe('2027-01-12-guest-checkout-2');
    expect(log.write(GUEST_CHECKOUT, { exclusive: true })).toBeUndefined();
  });
});

describe('DecisionLog.makeId', () => {
  const NOW = new Date('2027-01-12T10:09:41Z');
  const QUESTION = 'Should guests be able to check out without an account?';
  const unclaimed = () => true;
  let root: string;
  let state: string;
  let log: DecisionLog;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'notmycall-'));
    state = mkdtempSync(join(tmpdir(), 'notmycall-state-'));
    log = new DecisionLog(root, state);
  });
  afterEach(() => {
    removeFolder(root);
    removeFolder(state);
  });

  it.each([
    [{ question: QUESTION }, '2027-01-12-guests-able-check-out-without-account'],
    [{ title: 'Guest checkout', question: QUESTION }, '2027-01-12-guest-checkout'],
    [{ question: 'Czy używać Łodzi jako żółtej strefy?' }, '2027-01-12-czy-uzywac-lodzi-jako-zoltej-strefy'],
    [{ question: 'Straße, Ærø or İzmir for the naïve café?' }, '2027-01-12-strasse-aero-izmir-naive-cafe'],
    [{ question: 'Should we do it or not?' }, '2027-01-12-decision'],
    [{ question: '日本語の質問ですか?' }, '2027-01-12-decision'],
    [
      { question: 'Rename ../../etc/passwd to C:\\Windows\\system32?' },
      '2027-01-12-rename-etc-passwd-c-windows-system32',
    ],
    [
      { question: 'Adopt internationalisation-readiness-assessment-frameworks everywhere?' },
      '2027-01-12-adopt-internationalisation-readiness-assessment',
    ],
  ])('makes an id from %j', (source, id) => {
    expect(log.makeId(source, NOW, unclaimed)).toBe(id);
  });

  it('appends -2 and -3 when a decision or a claimed ticket already has the id', () => {
    const source = { title: 'Guest checkout', question: QUESTION };
    log.write({ ...ASSUMED, id: log.makeId(source, NOW, unclaimed) });
    const tickets = new Set(['2027-01-12-guest-checkout-2']);
    expect(log.makeId(source, NOW, (id) => !tickets.has(id))).toBe('2027-01-12-guest-checkout-3');
  });

  it('does not overwrite a decision when the write is exclusive', () => {
    log.write(GUEST_CHECKOUT);
    expect(log.write(ASSUMED, { exclusive: true })).toBeUndefined();
    expect(log.get(GUEST_CHECKOUT.id)?.status).toBe('decided');
    expect(readdirSync(join(root, 'decisions', '2027', '01'))).toEqual(['2027-01-12-guest-checkout.md']);
  });

  it('gives two processes asking the same titled question at once distinct ids and whole files', async () => {
    const perProcess = 20;
    const asking = [ask(root, state, perProcess), ask(root, state, perProcess)];
    for (const { lines } of asking) expect((await lines.next()).value).toBe('ready');
    for (const { child } of asking) child.stdin.end('go\n');
    const answers = await Promise.all(asking.map(async ({ lines }) => (await lines.next()).value as string));
    const ids = answers.flatMap((line) => JSON.parse(line) as string[]);

    const suffixes = Array.from({ length: 2 * perProcess }, (_, n) => (n ? `-${n + 1}` : ''));
    const expected = suffixes.map((suffix) => `2027-01-12-guest-checkout${suffix}`);
    expect(ids.sort()).toEqual(expected.sort());
    expect(readdirSync(join(root, 'decisions', '2027', '01')).sort()).toEqual(expected.map((id) => `${id}.md`).sort());
    for (const id of ids) expect(log.get(id)).toMatchObject({ id, status: 'assumed', title: 'Guest checkout' });
  });
});

function ask(root: string, state: string, count: number) {
  const quiet = '--disable-warning=ExperimentalWarning';
  const child = spawn(process.execPath, [quiet, join(FIXTURES, 'ask.ts'), root, state, `${count}`], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  return { child, lines: createInterface({ input: child.stdout })[Symbol.asyncIterator]() };
}
