import { mkdtempSync, readdirSync, renameSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TicketStore } from '../../src/state.js';
import { LocalTransport, writeLocalAnswer } from '../../src/transports/local.js';
import { type Answer, NotMyCallError, type Ticket } from '../../src/types.js';
import { removeFolder } from '../remove-folder.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

// As Windows does while another program, such as a virus scanner, briefly holds the target open.
function refuseRenames(times: number) {
  const locked = () => Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
  for (let n = 0; n < times; n++) {
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw locked();
    });
    vi.mocked(rename).mockImplementationOnce(async () => {
      throw locked();
    });
  }
}

afterEach(() => {
  vi.mocked(renameSync).mockReset();
  vi.mocked(rename).mockReset();
});

const question: Ticket = {
  id: '2026-12-17-guest-checkout',
  title: 'guest checkout',
  question: 'Should guests be able to check out without an account?',
  options: ['Yes, email only', 'No, account required'],
  recommendation: 0,
  priority: 'blocking',
  decider: 'priya',
  because: 'priya holds the role product, which owns scope.',
  askedAt: '2026-12-17T10:00:00.000Z',
  transport: 'local',
};

function answer(fields: Partial<Answer>): Answer {
  return { by: 'priya', at: '2026-12-17T10:14:00.000Z', via: 'cli', ...fields };
}

describe('LocalTransport', () => {
  let dir: string;
  let transport: LocalTransport;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'notmycall-'));
    transport = new LocalTransport(dir);
  });

  afterEach(() => {
    removeFolder(dir);
  });

  it('reads back an answer by option number', async () => {
    await new TicketStore(dir).save(question);
    expect(await transport.poll(question)).toBeNull();

    await writeLocalAnswer(dir, question.id, answer({ option: 1, text: 'B2B only, we need the VAT ID' }));
    expect(await transport.poll(question)).toEqual(answer({ option: 1, text: 'B2B only, we need the VAT ID' }));
    expect(await transport.poll(question)).toEqual(answer({ option: 1, text: 'B2B only, we need the VAT ID' }));
    expect(readdirSync(join(dir, 'answers'))).toEqual([`${question.id}.json`]);
  });

  it.each([
    ['with options', question],
    ['without options', { ...question, id: '2026-12-17-launch-date', options: undefined, recommendation: undefined }],
  ])("reads back an answer in the person's own words to a question %s", async (_, ticket) => {
    await new TicketStore(dir).save(ticket);
    await writeLocalAnswer(dir, ticket.id, answer({ text: 'Only for orders under 100 EUR' }));
    expect(await transport.poll(ticket)).toEqual(answer({ text: 'Only for orders under 100 EUR' }));
  });

  it('replaces an answer that another program briefly holds open on Windows', async () => {
    await new TicketStore(dir).save(question);
    await writeLocalAnswer(dir, question.id, answer({ option: 0 }));
    refuseRenames(2);
    await writeLocalAnswer(dir, question.id, answer({ option: 1 }));
    expect(await transport.poll(question)).toEqual(answer({ option: 1 }));
  });
});

describe('writeLocalAnswer', () => {
  let dir: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'notmycall-'));
    await new TicketStore(dir).save(question);
  });

  afterEach(() => {
    removeFolder(dir);
  });

  it.each([
    '2026-12-17-unknown',
    '../tickets/2026-12-17-guest-checkout',
    '..\\tickets\\2026-12-17-guest-checkout',
    'Guest-checkout',
  ])(
    'refuses an answer to %s, which is no open question',
    async (id) => {
      await expect(writeLocalAnswer(dir, id, answer({ option: 0 }))).rejects.toThrow(
        new NotMyCallError(`There is no open question ${id}. Run notmycall inbox to list them.`),
      );
      expect(readdirSync(dir)).toEqual(['tickets']);
      expect(await new TicketStore(dir).list()).toEqual([question]);
    },
  );

  it.each([-1, 2, 0.5])('refuses option index %s, which the question does not have', async (option) => {
    await expect(writeLocalAnswer(dir, question.id, answer({ option }))).rejects.toThrow(
      `Question ${question.id} has no option ${option + 1}. Answer with one of its numbers or in your own words.`,
    );
    expect(readdirSync(dir)).toEqual(['tickets']);
  });

  it('refuses an answer from anyone but the decider', async () => {
    await expect(writeLocalAnswer(dir, question.id, answer({ by: 'jordan', option: 0 }))).rejects.toThrow(
      `jordan cannot answer ${question.id}: it is priya's call.`,
    );
    expect(await new LocalTransport(dir).poll(question)).toBeNull();
  });
});
