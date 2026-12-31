import { setTimeout as pause } from 'node:timers/promises';
import { ASK_QUESTION_MAX_CODE_POINTS, ASK_SAVED_PATTERN_INTENT, ASK_SAVED_PATTERN_NOTE, readClassification, type AskClassification, type AskClassifier, type AskFolder, type AskSourceFolder, type HiddenTypes } from '@neburyx/contracts';
import type { AuditedModelCall, ModelAnswer } from '@neburyx/ee-ai-runtime';
import { isAuditUnavailableError } from '../audit-unavailable.js';
import { offeredIntents, questionsOf } from '../offered-questions.js';

export const CLASSIFY_PROMPT_ID = 'ask.classify';
export const CLASSIFY_PROMPT_VERSION = 1;
/** The action of the audit event of each classification call. */
export const CLASSIFY_AUDIT_ACTION = 'ask.classify';

/** The instructions of a call for a person who is not sent the operator's `classification.md`. */
const LISTED_INSTRUCTIONS = [
  'Choose which of the intents listed below the question asks for, and give the inputs it names.',
  'Reply with one JSON object and nothing else: {"intent": "<name of a listed intent>", "entities": {"<input>": "<text copied from the question>"}}.',
  'When no listed intent fits, reply {"intent": null, "entities": {}}.',
].join('\n');

function instructionsOf(source: AskSourceFolder, hidden: HiddenTypes | undefined): string {
  const { listed, text } = questionsOf(source, hidden);
  return listed ? `${LISTED_INSTRUCTIONS}\n\n## Intents\n\n${text ?? '(none)'}` : source.classification.text;
}

export function classificationRequestOf(source: AskSourceFolder, hidden: HiddenTypes | undefined, question: string, patternCatalog: string | undefined) {
  return { promptId: CLASSIFY_PROMPT_ID, version: CLASSIFY_PROMPT_VERSION, instructions: instructionsOf(source, hidden), values: valuesOf(question, patternCatalog) };
}

export interface ClassifierOptions {
  /** The audited model call: every call it makes writes its event. */
  readonly model: AuditedModelCall;
  /** The folder read at start-up; read at each question so a classifier built early sees it. */
  readonly folder: () => AskFolder | undefined;
  /**
   * How often a call the provider did not take is made again, within `timeoutMs` for all of them. The calls are made again here and not inside the provider's client, so that the caller is asked before each one.
   * Absent, there is one call.
   */
  readonly retries?: { readonly most: number; readonly timeoutMs: number; readonly wait?: (ms: number, signal: AbortSignal) => Promise<unknown> };
}

/** The failures a second call may not meet: the provider was not reached, was busy or failed. */
const RETRIED: ReadonlySet<string> = new Set(['unreachable', 'rate-limited', 'provider-error']);
const FIRST_WAIT_MS = 500;
const MOST_WAIT_MS = 8_000;
const wait = (ms: number, signal: AbortSignal): Promise<unknown> => pause(ms, undefined, { signal });

/** What the call is given besides the instructions: the question, and with a catalog the note and the catalog of the caller's own saved patterns, and nothing else. */
const valuesOf = (question: string, catalog: string | undefined): string => (catalog === undefined ? question : `${question}\n\n${ASK_SAVED_PATTERN_NOTE}\n${catalog}`);

/**
 * The classifier of Ask: one audited model call for a question, with the source's `classification.md` as the instructions of the call (so the audit's prompt hash is that file's hash) and the question as typed as its
 * values. A person from whom the file names something hidden is sent the list of the questions they may ask in its place.
 * The reply is read strictly; whatever does not fit, and every failure of the provider, is a cause with a fixed sentence and no word of the model. Only a failure of `RETRIED` is followed by another call, and only as `retries` allows.
 */
export function createAskClassifier(options: ClassifierOptions): AskClassifier {
  return {
    availability: () => ({ available: true }),
    async classify(input, signal): Promise<AskClassification> {
      const length = [...input.question].length;
      if (input.question.trim() === '' || length > ASK_QUESTION_MAX_CODE_POINTS) throw new RangeError('a question is not blank and at most the limit of code points');
      const source = options.folder()?.source(input.sourceId);
      if (source === undefined) return { ok: false, cause: 'no-ask-for-source' };
      const { retries } = options;
      const most = retries?.most ?? 0;
      const within = retries === undefined || most === 0 ? signal : AbortSignal.any([signal, AbortSignal.timeout(retries.timeoutMs)]);
      const once = async (): Promise<ModelAnswer | undefined> => {
        try {
          return await options.model.call(
            classificationRequestOf(source, input.hidden, input.question, input.patternCatalog),
            { action: CLASSIFY_AUDIT_ACTION, actorId: input.actorId, actorRole: input.actorRole, traceId: input.traceId, sourceId: input.sourceId, ...(input.investigationId === undefined ? {} : { investigationId: input.investigationId }) },
            within,
          );
        } catch (error) {
          // the call has written its failed event; only a failure to write it is not an answer
          if (isAuditUnavailableError(error)) throw error;
          return undefined;
        }
      };
      let answer = await once();
      for (let tried = 0; tried < most && answer?.status === 'failed' && RETRIED.has(answer.code); tried += 1) {
        const waited = await (retries?.wait ?? wait)(Math.min(FIRST_WAIT_MS * 2 ** tried, MOST_WAIT_MS), within).then(() => true, () => false);
        if (!waited) break;
        await input.beforeRetry?.();
        answer = await once();
      }
      if (answer === undefined) return { ok: false, cause: 'model-failed' };
      if (answer.status === 'refused') return { ok: false, cause: 'model-declined' };
      if (answer.status === 'failed') return { ok: false, cause: 'model-failed' };
      const read = readClassification(answer.text, [...offeredIntents(source, input.hidden).map((intent) => intent.name), ...(input.patternCatalog === undefined ? [] : [ASK_SAVED_PATTERN_INTENT])]);
      if (!read.ok) return { ok: false, cause: read.cause };
      return read.intent === null ? { ok: false, cause: 'no-intent' } : { ok: true, intent: read.intent, entities: read.entities };
    },
  };
}
