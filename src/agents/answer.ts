import { DEFAULTS } from '../defaults.js';
import { findSecret } from '../secrets.js';
import { text } from '../texts.js';
import type { AgentAnswer, Ticket } from '../types.js';

type CheckedAnswer = { ok: true; answer: AgentAnswer } | { ok: false; messages: string[] };

interface AnswerContext {
  /** Key of the agent decider that answered. */
  by: string;
  /** ISO 8601. */
  at: string;
}

const limits = DEFAULTS.agentAnswer;

const EXPECTED = {
  boolean: 'agent.expected_boolean',
  number: 'agent.expected_number',
  string: 'agent.expected_text',
} as const;

function typeProblem(field: string, value: unknown, type: keyof typeof EXPECTED): string[] {
  return value === undefined || typeof value === type ? [] : [text(EXPECTED[type], { field })];
}

function tooLong(field: string, value: unknown, max: number): string[] {
  if (typeof value !== 'string' || value.length <= max) return [];
  return [text('ask.too_long', { field, length: value.length, max })];
}

function choiceProblems(ticket: Ticket, option: unknown, answer: unknown, escalate: boolean): string[] {
  const written = typeof answer === 'string' && answer.trim() !== '';
  if (typeof option === 'number' && written) return [text('agent.both')];
  if (typeof option === 'number') {
    const max = ticket.options?.length ?? 0;
    if (max === 0) return [text('agent.no_options')];
    return Number.isInteger(option) && option >= 1 && option <= max ? [] : [text('agent.option', { option, max })];
  }
  return written || escalate || option !== undefined ? [] : [text('agent.answer_missing')];
}

function secretProblems(fields: Array<[string, unknown]>): string[] {
  return fields.flatMap(([field, value]) => {
    const match = typeof value === 'string' ? findSecret(value) : undefined;
    return match === undefined ? [] : [text('ask.secret', { field, character: match.index + 1 })];
  });
}

/** The option is 1-based, as on the wire; the answer keeps it zero-based. */
export function checkAgentAnswer(
  ticket: Ticket,
  response: Record<string, unknown>,
  context: AnswerContext,
): CheckedAnswer {
  const { option, text: answer, confidence, reason, escalate, model } = response;
  const messages = [
    ...typeProblem('option', option, 'number'),
    ...typeProblem('text', answer, 'string'),
    ...typeProblem('escalate', escalate, 'boolean'),
    ...typeProblem('model', model, 'string'),
    ...choiceProblems(ticket, option, answer, escalate === true),
    ...tooLong('text', answer, limits.textMaxLength),
  ];
  const inRange = typeof confidence === 'number' && confidence >= 0 && confidence <= 1;
  if (!inRange) messages.push(text('agent.confidence'));
  if (typeof reason !== 'string' || reason.trim() === '') messages.push(text('agent.reason_missing'));
  messages.push(
    ...tooLong('reason', reason, limits.reasonMaxLength),
    ...tooLong('model', model, limits.modelMaxLength),
    ...secretProblems([
      ['text', answer],
      ['reason', reason],
      ['model', model],
    ]),
  );
  if (messages.length > 0) return { ok: false, messages };
  const written = typeof answer === 'string' && answer.trim() !== '';
  return {
    ok: true,
    answer: {
      by: context.by,
      ...(typeof option === 'number' ? { option: option - 1 } : {}),
      ...(written ? { text: answer } : {}),
      confidence: confidence as number,
      reason: reason as string,
      ...(escalate === true ? { escalate } : {}),
      ...(typeof model === 'string' ? { model } : {}),
      at: context.at,
    },
  };
}
