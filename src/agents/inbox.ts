import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ID_PATTERN } from '../record.js';
import { PRIVATE_DIR, REMOVE, TicketStore } from '../state.js';
import { text } from '../texts.js';
import { type AgentAnswer, NotMyCallError, type Ticket } from '../types.js';

/** The transport of a ticket that waits for an agent decider to answer from its own session. */
export const AGENT_TRANSPORT = 'agent';

/** Questions routed to agent deciders, and the answers they gave, in the state directory until sync records them. */
export class AgentInbox {
  private readonly stateDir: string;
  private readonly tickets: TicketStore;

  constructor(stateDir: string) {
    this.stateDir = stateDir;
    this.tickets = new TicketStore(stateDir);
  }

  /** Open questions routed to `agent`, oldest first. */
  async questions(agent: string): Promise<Ticket[]> {
    const open = await this.tickets.list();
    return open.filter((ticket) => ticket.transport === AGENT_TRANSPORT && ticket.decider === agent);
  }

  /**
   * Keeps the answer of `answer.by` for sync to record. Throws when the question is not that agent's to answer, or when
   * the agent has already answered it.
   */
  async answer(id: string, answer: AgentAnswer): Promise<void> {
    const agent = answer.by;
    const ticket = ID_PATTERN.test(id) ? await this.tickets.get(id) : undefined;
    if (!ticket) throw new NotMyCallError(text('agent.question_missing', { id, agent }));
    if (ticket.askedBy === agent) throw new NotMyCallError(text('agent.own_question', { id, agent }));
    if (ticket.transport !== AGENT_TRANSPORT || ticket.decider !== agent) {
      throw new NotMyCallError(text('error.answer_person', { id, person: agent, decider: ticket.decider }));
    }
    if (!(await this.createOnce(id, answer))) throw new NotMyCallError(text('agent.answered', { id, agent }));
  }

  async read(id: string): Promise<AgentAnswer | null> {
    if (!ID_PATTERN.test(id)) return null;
    try {
      return JSON.parse(await readFile(this.file(id), 'utf8')) as AgentAnswer;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async remove(id: string): Promise<void> {
    if (ID_PATTERN.test(id)) await rm(this.file(id), REMOVE);
  }

  private async createOnce(id: string, answer: AgentAnswer): Promise<boolean> {
    const file = this.file(id);
    const temporary = `${file}.${randomUUID()}.tmp`;
    await mkdir(join(this.stateDir, 'agent-answers'), PRIVATE_DIR);
    await writeFile(temporary, `${JSON.stringify(answer, null, 2)}\n`);
    try {
      await link(temporary, file);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error;
    } finally {
      await rm(temporary, REMOVE);
    }
  }

  private file(id: string): string {
    return join(this.stateDir, 'agent-answers', `${id}.json`);
  }
}
