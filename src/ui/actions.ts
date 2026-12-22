import { basename } from 'node:path';
import { loadConfig, repoRoot } from '../config.js';
import { DecisionLog } from '../decisions.js';
import type { Engine } from '../engine.js';
import { ENV_PREFIX } from '../names.js';
import { findSecret } from '../secrets.js';
import { stateDir } from '../state.js';
import { text } from '../texts.js';
import { type Decision, NotMyCallError } from '../types.js';
import { isObject } from '../values.js';
import { buildOverview, type Overview, waitsForOwner } from './overview.js';

/** What the page asks the server to do. `option` is zero-based, as in the engine. */
export type Action =
  | { action: 'answer'; id: string; option?: number; text?: string }
  | { action: 'confirm'; id: string }
  | { action: 'defer'; id: string; reason: string }
  | { action: 'cancel'; id: string }
  | { action: 'resolve'; id: string };

interface ActionContext {
  engine: Engine;
  cwd: string;
  /** Person key the page acts as. Without one, every action is refused. */
  me?: string;
}

const ACTIONS = ['answer', 'confirm', 'defer', 'cancel', 'resolve'] as const;

function field(body: Record<string, unknown>, name: string): string | undefined {
  const value = body[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new NotMyCallError(text('ui.action_invalid'));
  return value;
}

/** Reads an action from the JSON body of a request, and refuses anything else. */
export function parseAction(body: unknown): Action {
  if (!isObject(body)) throw new NotMyCallError(text('ui.action_invalid'));
  const action = ACTIONS.find((name) => name === body.action);
  const id = field(body, 'id');
  if (action === undefined || id === undefined) throw new NotMyCallError(text('ui.action_invalid'));
  switch (action) {
    case 'answer': {
      const { option } = body;
      const words = field(body, 'text');
      if (option !== undefined && (!Number.isInteger(option) || (option as number) < 0)) {
        throw new NotMyCallError(text('ui.action_invalid'));
      }
      if (option === undefined && !words?.trim()) throw new NotMyCallError(text('error.answer_empty', { id }));
      return { action, id, option: option as number | undefined, text: words?.trim() || undefined };
    }
    case 'defer':
      return { action, id, reason: field(body, 'reason') ?? '' };
    default:
      return { action, id };
  }
}

async function decisionLog(cwd: string): Promise<DecisionLog> {
  const config = await loadConfig(cwd);
  return new DecisionLog(await repoRoot(cwd), await stateDir(cwd), config.decisionsDir);
}

function agentChoice(decision: Decision | undefined, id: string): { option?: number; text?: string } {
  if (decision === undefined || !waitsForOwner(decision)) {
    throw new NotMyCallError(text('ui.confirm_missing', { id }));
  }
  return decision.assumed === undefined ? { text: decision.decision } : { option: decision.assumed };
}

/** Runs an action through the engine, as the person the page acts as, and says what it did. */
export async function runAction(action: Action, { engine, cwd, me }: ActionContext): Promise<string> {
  if (me === undefined) throw new NotMyCallError(text('ui.read_only', { variable: `${ENV_PREFIX}USER` }));
  const { id } = action;
  switch (action.action) {
    case 'answer': {
      const decision = await engine.answer(id, { option: action.option, text: action.text, by: me });
      const file = decision.file!;
      const answered = text(decision.overturned ? 'ui.answered_overturned' : 'ui.answered', { file });
      return findSecret(action.text ?? '') ? `${answered} ${text('cli.answer_secret', { file })}` : answered;
    }
    case 'confirm': {
      const choice = agentChoice((await decisionLog(cwd)).get(id), id);
      const decision = await engine.answer(id, { ...choice, by: me });
      return text('ui.confirmed', { file: decision.file! });
    }
    case 'defer':
      await engine.defer(id, { by: me, reason: action.reason });
      return text('cli.defer_done', { id });
    case 'cancel':
      await engine.cancel(id);
      return text('cli.cancel_done', { id });
    case 'resolve': {
      const decision = await engine.resolve(id);
      return text('cli.resolve_done', { file: decision.file! });
    }
  }
}

/** Reads what the page shows: the open questions through the engine, then the decisions. */
export async function readOverview(engine: Engine, cwd: string, me: string | undefined, now: Date): Promise<Overview> {
  const checked = await engine.check();
  if (checked.status === 'refused') throw new NotMyCallError(checked.messages.join('\n'), checked.next);
  const root = await repoRoot(cwd);
  const config = await loadConfig(cwd);
  const state = await stateDir(cwd);
  return buildOverview({
    repo: basename(root),
    config,
    tickets: checked.status === 'open' ? checked.tickets : [],
    decisions: new DecisionLog(root, state, config.decisionsDir).list(),
    me,
    readOnly: me === undefined,
    now,
  });
}
