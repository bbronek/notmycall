import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AGENT_TRANSPORT, AgentInbox } from '../../src/agents/inbox.js';
import { TicketStore } from '../../src/state.js';
import { type AgentAnswer, NotMyCallError, type Ticket } from '../../src/types.js';
import { removeFolder } from '../remove-folder.js';

const forCto: Ticket = {
  id: '2027-03-02-webhook-retries',
  title: 'webhook retries',
  question: 'Retry failed webhooks three or five times?',
  options: ['Three', 'Five'],
  recommendation: 0,
  kind: 'architecture',
  priority: 'blocking',
  decider: 'cto',
  because: 'tech-lead decides architecture, and cto answers first for priya',
  askedBy: 'alex',
  askedAt: '2027-03-02T10:13:41.000Z',
  transport: AGENT_TRANSPORT,
};

const forPm: Ticket = {
  ...forCto,
  id: '2027-03-02-empty-cart-copy',
  title: 'empty cart copy',
  question: 'What should the empty cart say?',
  kind: 'copy',
  decider: 'pm',
  because: 'product decides copy, and pm answers first for jordan',
  askedAt: '2027-03-02T09:00:00.000Z',
};

const forPriya: Ticket = {
  ...forCto,
  id: '2027-03-02-retry-budget',
  question: 'May retries cost more than the provider fee?',
  kind: 'pricing',
  decider: 'priya',
  because: 'founder decides pricing, and priya is first with that role',
  transport: 'local',
};

const reason = 'ADR 7 caps retries at three, and the provider deduplicates for 24 hours.';

function answer(fields: Partial<AgentAnswer> = {}): AgentAnswer {
  return { by: 'cto', option: 0, confidence: 0.85, reason, at: '2027-03-02T10:14:03.000Z', ...fields };
}

describe('AgentInbox', () => {
  let dir: string;
  let inbox: AgentInbox;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'notmycall-'));
    inbox = new AgentInbox(dir);
    const store = new TicketStore(dir);
    for (const ticket of [forCto, forPm, forPriya]) await store.save(ticket);
  });

  afterEach(() => {
    removeFolder(dir);
  });

  it("keeps an agent's answer apart from a person's answer to the same question", async () => {
    await inbox.answer(forCto.id, answer());
    expect(readdirSync(dir).sort()).toEqual(['agent-answers', 'tickets']);
  });

  it('takes one answer per agent per question', async () => {
    await inbox.answer(forCto.id, answer());
    await expect(inbox.answer(forCto.id, answer({ option: 1 }))).rejects.toThrow(
      new NotMyCallError(
        `cto already answered ${forCto.id}. Only its first answer counts, and its owner can still change it.`,
      ),
    );
    expect(await inbox.read(forCto.id)).toEqual(answer());
  });

  it.each([
    '2027-03-02-unknown',
    '../tickets/2027-03-02-webhook-retries',
    '..\\tickets\\2027-03-02-webhook-retries',
    'Webhook-retries',
  ])('refuses an answer to %s, which is no open question', async (id) => {
    await expect(inbox.answer(id, answer())).rejects.toThrow(
      new NotMyCallError(`There is no open question ${id} for cto. List the questions waiting for cto first.`),
    );
    expect(await inbox.read(id)).toBeNull();
    expect(readdirSync(dir)).toEqual(['tickets']);
  });

  it('refuses an answer to a question routed to another decider', async () => {
    await expect(inbox.answer(forPm.id, answer())).rejects.toThrow(`cto cannot answer ${forPm.id}: it is pm's call.`);
    await expect(inbox.answer(forPriya.id, answer())).rejects.toThrow(
      `cto cannot answer ${forPriya.id}: it is priya's call.`,
    );
    expect(readdirSync(dir)).toEqual(['tickets']);
  });

  it('refuses an answer to a question the answering agent asked', async () => {
    const own = { ...forCto, askedBy: 'cto' };
    await new TicketStore(dir).save(own);
    await expect(inbox.answer(own.id, answer())).rejects.toThrow(`cto asked ${own.id}, so cto cannot answer it.`);
    expect(await inbox.read(own.id)).toBeNull();
  });
});
