import { ASK_SAVED_PATTERN_NOTE, type AskFolder, type AssistantRouterReply, type HiddenTypes } from '@neburyx/contracts';
import { type AuditedModelCall, type FailureCode, type ModelAnswer } from '@neburyx/ee-ai-runtime';
import { isAuditUnavailableError } from '../audit-unavailable.js';
import { estimateTokens } from '../case-summary/assemble.js';
import { questionsOf } from '../offered-questions.js';
import { checkTurnAccess, noteModelAnswer, startModelCall } from './turn-audit.js';
import { buildAssistantInstructions, type AssistantInstructions } from './instructions.js';
import { readRouterReply } from './router-reply.js';

export const ROUTER_PROMPT_ID = 'assistant.route';
export const ROUTER_PROMPT_VERSION = 12;
export const ROUTER_AUDIT_ACTION = 'assistant.route';

const NO_KEYS = '(none)';
const NOT_A_ROUTE_NOTE = 'Your last reply was not a route. Reply with one route object only: start with { and write nothing before or after it, no reasoning.';
const REPEATS = 1;

export interface RouterOptions {
  readonly model: AuditedModelCall;
  readonly folder: () => AskFolder | undefined;
  readonly instructions: (hiddenNames?: readonly string[]) => AssistantInstructions | undefined;
  readonly maxInputTokens: () => number;
  /** The calls of a whole turn; the router repeats a reply that is not a route only when it leaves room for the answer too. */
  readonly maxCalls?: () => number;
  /** Whether a message that needs several reads is placed on its first read (the agent may read more than once); otherwise such a message is not placed. */
  readonly multiRead?: () => boolean;
}

export interface RouterInput {
  readonly sourceId: string;
  readonly investigationId: string;
  readonly message: string;
  readonly viewElementKeys: readonly string[];
  /** The elements in view as the router names them, each with a key of the context's table (see `withView`); absent, the client's own keys are listed as they were sent. */
  readonly viewText?: string;
  readonly actorId: string;
  readonly actorRole: Parameters<AuditedModelCall['call']>[1]['actorRole'];
  readonly traceId: string;
  readonly patternCatalog?: string;
  /** What of the source is hidden from the person: no text of the operator's that names it is sent. */
  readonly hidden?: HiddenTypes | undefined;
  /** The earlier turns of this person's thread as the router is shown them, with the elements they name by key; absent when there is none. */
  readonly context?: string;
  /** Whether a reply that was read fits this turn; one that does not is treated as a reply that is not a route. */
  readonly accepts?: (reply: AssistantRouterReply) => boolean;
  /** The request's `confirmPerson`: asked before each call, which rejects without the call being made. */
  readonly confirmPerson?: (() => Promise<void>) | undefined;
}

export type RouterOutcome =
  | { readonly status: 'routed'; readonly reply: AssistantRouterReply; readonly calls: number }
  | { readonly status: 'unplaced'; readonly calls: number }
  | { readonly status: 'too-large' }
  | { readonly status: 'failed'; readonly code: FailureCode | 'refused' };

/** What the call is given besides the instructions: the message as typed, the context of the thread, the keys of the view and, with a catalog, the note and the catalog of the caller's own saved patterns. */
export const routerValuesOf = (input: Pick<RouterInput, 'message' | 'context' | 'viewText' | 'viewElementKeys' | 'patternCatalog'>): string =>
  [`Message:\n${input.message}`, ...(input.context === undefined ? [] : [input.context]), input.viewText === undefined ? `Keys of the elements in view:\n${input.viewElementKeys.length === 0 ? NO_KEYS : input.viewElementKeys.join('\n')}` : `In view:\n${input.viewText}`, ...(input.patternCatalog === undefined ? [] : [`${ASK_SAVED_PATTERN_NOTE}\n${input.patternCatalog}`])].join('\n\n');

export const routerInstructionsOf = (prompt: string, questions: string | undefined, multiRead: boolean): AssistantInstructions => buildAssistantInstructions(questions === undefined ? prompt : `${prompt}\n\n# This source's questions\n\n${questions}`, multiRead);

/**
 * One audited call of the router, with the router's prompt and the source's questions (`questionsOf`) as the instructions (so the audit's instructions hash covers both) and the message as typed in the values.
 * The route is read strictly, alone or on the last line after the model's reasoning; a reply that is not one is asked for once more with a fixed note, and a second one is `unplaced`.
 */
export function createAssistantRouter(options: RouterOptions): (input: RouterInput, signal: AbortSignal) => Promise<RouterOutcome> {
  return async (input, signal) => {
    const base = options.instructions(input.hidden?.names);
    if (base === undefined) return { status: 'failed', code: 'rejected' };
    const source = options.folder()?.source(input.sourceId);
    const multiRead = options.multiRead?.() === true;
    const questions = source === undefined ? undefined : questionsOf(source, input.hidden).text;
    const instructions = routerInstructionsOf(base.prompt, questions, multiRead);
    const asked = routerValuesOf(input);
    const allowed = Math.min(REPEATS + 1, Math.max(1, (options.maxCalls?.() ?? REPEATS + 1) - 1));
    for (let call = 1; call <= allowed; call += 1) {
      // a turn that was cancelled or ran out of time while the first reply was read makes no second call
      if (call > 1 && signal.aborted) return { status: 'failed', code: 'timeout' };
      const values = call === 1 ? asked : `${asked}\n\n${NOT_A_ROUTE_NOTE}`;
      if (estimateTokens(instructions.text, values) > options.maxInputTokens()) return call === 1 ? { status: 'too-large' } : { status: 'unplaced', calls: call - 1 };
      const outcome = await routeOnce(options, instructions, input, values, signal, call);
      if (outcome !== 'not-a-route') return outcome;
    }
    return { status: 'unplaced', calls: allowed };
  };
}

/** The answer as the call's record may keep it: a reply that ends with its route loses the text before it, whatever the call came to. */
function recordable(answer: ModelAnswer): ModelAnswer {
  const kept = (text: string): string => {
    const read = readRouterReply(text);
    return read.ok ? read.kept : text;
  };
  if (answer.status === 'ok') return { ...answer, text: kept(answer.text) };
  return answer.received === undefined ? answer : { ...answer, received: kept(answer.received) };
}

/** One call of the router: a route, a failure, or `not-a-route` for a reply that is not one. */
async function routeOnce(options: RouterOptions, instructions: AssistantInstructions, input: RouterInput, values: string, signal: AbortSignal, call: number): Promise<RouterOutcome | 'not-a-route'> {
  let answer;
  await checkTurnAccess(input);
  const record = startModelCall({ modelRef: options.model.modelRef, promptId: ROUTER_PROMPT_ID, promptVersion: ROUTER_PROMPT_VERSION, instructionsSha256: instructions.sha256, instructions: instructions.text, values });
  try {
    answer = await options.model.call(
      { promptId: ROUTER_PROMPT_ID, version: ROUTER_PROMPT_VERSION, instructions: instructions.text, values },
      { action: ROUTER_AUDIT_ACTION, actorId: input.actorId, actorRole: input.actorRole, traceId: input.traceId, sourceId: input.sourceId, investigationId: input.investigationId, ...(record.runId === undefined ? {} : { runId: record.runId }), onProviderAnswer: (given) => record.received(recordable(given)) },
      signal,
    );
  } catch (error) {
    record.end({ error, aborted: signal.aborted });
    // an event that cannot be built withholds the answer; any other failure of the call is the service's
    if (isAuditUnavailableError(error)) throw error;
    return { status: 'failed', code: 'unreachable' };
  }
  noteModelAnswer({ ...(answer.status === 'ok' ? { model: answer.model } : {}), ...(answer.usage === undefined ? {} : { usage: answer.usage }) });
  if (answer.status !== 'ok') {
    record.end({ aborted: signal.aborted });
    return answer.status === 'refused' ? { status: 'failed', code: 'refused' } : { status: 'failed', code: answer.code };
  }
  const read = readRouterReply(answer.text);
  const fits = read.ok && (input.accepts?.(read.reply) ?? true);
  record.end({ aborted: signal.aborted, ...(fits ? {} : { notARoute: true }) });
  return read.ok && fits ? { status: 'routed', reply: read.reply, calls: call } : 'not-a-route';
}
