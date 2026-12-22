import type { Decision } from '../../src/types.js';

export function decision(id: string, fields: Partial<Decision> = {}): Decision {
  const answer = { status: 'decided', decision: 'Yes.', decidedBy: 'priya', via: 'inbox' } as const;
  return { id, question: `${id}?`, ...answer, decidedAt: `${id.slice(0, 10)}T09:00:00Z`, ...fields };
}
