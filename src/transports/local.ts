import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { BIN } from '../names.js';
import { ID_PATTERN } from '../record.js';
import { REMOVE, TicketStore, writeAtomic } from '../state.js';
import { text } from '../texts.js';
import { type Answer, NotMyCallError, type Ticket, type Transport } from '../types.js';

function answerFile(stateDir: string, id: string): string {
  return join(stateDir, 'answers', `${id}.json`);
}

export async function writeLocalAnswer(dir: string, id: string, answer: Answer): Promise<void> {
  const ticket = ID_PATTERN.test(id) ? await new TicketStore(dir).get(id) : undefined;
  if (!ticket) throw new NotMyCallError(text('error.question_missing', { id, bin: BIN }));
  if (answer.by !== ticket.decider) {
    throw new NotMyCallError(text('error.answer_person', { id, person: answer.by, decider: ticket.decider }));
  }
  if (answer.option !== undefined && ticket.options?.[answer.option] === undefined) {
    throw new NotMyCallError(text('error.answer_option', { id, option: answer.option + 1 }));
  }
  await writeAtomic(answerFile(dir, id), `${JSON.stringify(answer, null, 2)}\n`);
}

export async function removeLocalAnswer(dir: string, id: string): Promise<void> {
  await rm(answerFile(dir, id), REMOVE);
}

export class LocalTransport implements Transport {
  readonly name = 'local';
  private readonly stateDir: string;

  constructor(stateDir: string) {
    this.stateDir = stateDir;
  }

  async post(): Promise<undefined> {
    return undefined;
  }

  async poll(ticket: Ticket): Promise<Answer | null> {
    try {
      return JSON.parse(await readFile(answerFile(this.stateDir, ticket.id), 'utf8')) as Answer;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async confirm(ticket: Ticket): Promise<void> {
    await removeLocalAnswer(this.stateDir, ticket.id);
  }
}
