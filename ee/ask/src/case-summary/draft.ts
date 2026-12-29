import { ExtensionRefusal, rulesFailureOf, type SummaryFailureKind, type SummarySentence } from '@neburyx/contracts';
import { plainSentences } from './judge.js';
import type { AuditedCallContext, AuditedModelCall } from '@neburyx/ee-ai-runtime';
import type { FailureCode, ModelAnswer } from '@neburyx/ee-ai-runtime';
import type { SummaryCallEnd } from './run-store.js';
import { refusedTokensOf } from '../audit-refusal.js';
import { estimateTokens } from './assemble.js';
import { MAX_SUMMARY_SENTENCES } from './instructions.js';
import { parseTable, rowSentenceOf, type TableDraft } from '../assistant/table.js';

const SUMMARY_PROMPT_ID = 'case-summary';
const SUMMARY_PROMPT_VERSION = 1;

const NO_GUARD = Number.POSITIVE_INFINITY;

function endOf(number: number, answer: ModelAnswer, durationMs: number, cancelled: 'client' | 'limit' | undefined): Omit<SummaryCallEnd, 'runId'> {
  const tokens = 'usage' in answer && answer.usage?.kind === 'known' ? { tokensIn: answer.usage.inputTokens, tokensOut: answer.usage.outputTokens } : {};
  const cancel = cancelled === undefined ? {} : { status: 'cancelled' as const, failureKind: cancelled === 'limit' ? 'timeLimit' : 'cancelled' };
  if (answer.status === 'ok') return { number, status: 'answered', replyText: answer.text, durationMs, ...tokens, ...cancel };
  const received = answer.received === undefined ? {} : { replyText: answer.received };
  if (answer.status === 'refused') return { number, status: 'refused', ...received, durationMs, ...tokens, ...cancel };
  return { number, status: 'failed', failureKind: FAILURE_KINDS[answer.code], ...received, durationMs, ...tokens, ...cancel };
}

const FORMAT_NOTE = 'Your last reply did not fit the reply format. Reply again, in the reply format only.';
const VERDICT_NOTE = 'Your last reply stated a conclusion. Describe only what the elements show.';
const NOTHING_LEFT_NOTE = 'No sentence of your last reply passed the checks. Reply again, with sentences that cite the elements given.';

const FAILURE_KINDS: Readonly<Record<FailureCode, SummaryFailureKind>> = {
  timeout: 'timeout',
  unreachable: 'unreachable',
  rejected: 'rejected',
  'rate-limited': 'rate-limited',
  'provider-error': 'provider-error',
  'bad-reply': 'bad-reply',
  truncated: 'truncated',
};

/** What the checks left of the last reply that was checked. */
export interface Checked {
  readonly kept: number;
  readonly removed: number;
}

export type Drafted =
  | { readonly status: 'drafted'; /** The table the reply drafted when the form was asked for: every row the reply held, in order (the sentences are these rows read as sentences). */ readonly table?: TableDraft; /** The fixed sentence for the types the reply named as having no description, when the caller accepted them. */ readonly noDescription?: string; readonly sentences: readonly SummarySentence[]; readonly removed: number; readonly calls: number; /** Whether the last reply held verdict wording, with no call left to repeat it. */ readonly verdictFound: boolean; /** The model the provider says produced the reply that was accepted. */ readonly model: string }
  | { readonly status: 'tooLarge'; readonly calls: number }
  | { readonly status: 'timeLimit'; readonly calls: number; readonly checked?: Checked }
  | { readonly status: 'failed'; readonly kind: SummaryFailureKind; readonly calls: number; readonly checked?: Checked };

interface Judgement {
  readonly kept: readonly { readonly text: string; readonly cites: readonly string[] }[];
  readonly removed: number;
  readonly verdictFound: boolean;
}

interface CheckRefused {
  readonly refused: 'worker-failed' | 'timeout' | 'cancelled';
}

/** What a caller keeps of one model call besides the summary's own record: the run it belongs to, what the provider returned, and how the call ended. */
interface CallTrace {
  readonly runId?: string;
  received(answer: ModelAnswer): void;
  end(outcome: { readonly error?: unknown; readonly aborted: boolean }): void;
}

export interface DraftOptions {
  readonly call: AuditedModelCall;
  readonly context: AuditedCallContext;
  readonly instructions: string;
  readonly values: string;
  /** The prompt the calls name; the case summary's when absent. */
  readonly prompt?: { readonly id: string; readonly version: number };
  /** The most the whole text of one submission may weigh, in the estimate of tokens; none when absent. A submission over it is not sent, and the draft ends as too large. */
  readonly maxInputTokens?: number;
  /** The checks of a reply that fits the format: what is kept, how many were removed, and whether a sentence was removed for its wording. */
  readonly judge: (sentences: readonly SummarySentence[], signal: AbortSignal, table?: TableDraft) => Promise<Judgement | CheckRefused> | Judgement | CheckRefused;
  /** Told why a check could not run, which is not a reply that cited nothing: the click ends at once, with no further call. */
  readonly onCheckRefused?: (reason: CheckRefused['refused']) => void;
  /** The form of the answer the turn asked for: with `table` the reply is read as a table. */
  readonly form?: 'table';
  readonly maxCalls: number;
  /** The most calls that may repeat a reply that did not pass; the case summary repeats as often as its call limit allows. */
  readonly repeats?: number;
  readonly totalTimeoutMs: number;
  readonly signal: AbortSignal;
  readonly now?: () => number;
  /** Told the number of calls made so far each time one is about to be made, so a failure that follows can say how many there were. */
  readonly onCall?: (calls: number) => void;
  /** Asked before each call is recorded and sent: one that throws ends the draft with no further call and is thrown to the caller. */
  readonly stillAllowed?: () => Promise<void>;
  /** Told as each call is about to be made, so the caller can keep a record of it; the case summary keeps its own. */
  readonly trace?: (call: { readonly number: number; readonly instructions: string; readonly values: string }) => CallTrace;
  /** A reply that is not sentences but is one the caller reads itself: when this accepts a reply's text, the draft ends there with that text. Absent, every reply must be sentences, as the case summary has it. */
  readonly alternative?: (text: string) => boolean;
  /** Accepts the names a reply says have no description, beside its sentences: the fixed sentence the server writes from them, or undefined when a name is not one it may take, which is a reply that does not fit. Absent, a reply may have no such member. */
  readonly noDescription?: (names: readonly string[]) => string | undefined;
  /** Keeps the record of each request: written before the request is made, finished when it ends. A write that fails ends the click. */
  readonly record?: {
    beforeCall(call: { readonly number: number; readonly instructions: string; readonly values: string; readonly startedAt: Date }): Promise<void>;
    afterCall(end: Omit<SummaryCallEnd, 'runId'>): Promise<void>;
  };
  /** Asked between the record of each call and its sending: one that rejects ends the draft with its rejection, the record closed as unsent and nothing more sent. */
  readonly confirmPerson?: (() => Promise<void>) | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The sentences of a reply of the exact shape `{"sentences":[{"text","cites"}]}`, with the optional member `noDescription` (a list of names), with at most the sentence limit; anything else is undefined. When a table is asked for, a reply of the shape `{"table":{...}}` (with `noDescription` as well, optionally) is read instead, its rows as the sentences. */
function parseReply(text: string, table: boolean): { readonly sentences: readonly SummarySentence[]; readonly noDescription?: readonly string[]; readonly table?: TableDraft } | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (table && isRecord(json) && 'table' in json) {
    if (!['table', 'noDescription,table'].includes(Object.keys(json).sort().join())) return undefined;
    const drafted = parseTable(json['table']);
    const named = json['noDescription'];
    if (drafted === undefined || ('noDescription' in json && (!Array.isArray(named) || named.length === 0 || !named.every((name): name is string => typeof name === 'string' && name !== '')))) return undefined;
    return { sentences: drafted.rows.map((row) => rowSentenceOf(row)), table: drafted, ...(Array.isArray(named) ? { noDescription: named as string[] } : {}) };
  }
  if (!isRecord(json) || !['sentences', 'noDescription,sentences'].includes(Object.keys(json).sort().join()) || !Array.isArray(json['sentences']) || json['sentences'].length > MAX_SUMMARY_SENTENCES) return undefined;
  // a table is asked for: sentences stand only to carry the names of types that have no description, with no sentence
  if (table && json['sentences'].length > 0) return undefined;
  const named = json['noDescription'];
  if ('noDescription' in json && (!Array.isArray(named) || named.length === 0 || !named.every((name): name is string => typeof name === 'string' && name !== ''))) return undefined;
  const sentences: SummarySentence[] = [];
  for (const entry of json['sentences'] as unknown[]) {
    if (!isRecord(entry) || Object.keys(entry).sort().join() !== 'cites,text') return undefined;
    const { text: sentence, cites } = entry;
    if (typeof sentence !== 'string' || sentence === '' || !Array.isArray(cites) || !cites.every((cite): cite is string => typeof cite === 'string' && cite !== '')) return undefined;
    sentences.push({ text: sentence, cites });
  }
  return { sentences, ...(Array.isArray(named) ? { noDescription: named as string[] } : {}) };
}

/**
 * Calls the model until a reply fits the reply format, within the call limit and the total time limit. A reply that is whole but does not fit gets one more call with a fixed note; anything the provider itself
 * fails at ends the click at once. The call in flight is aborted when the total time is spent or the client gives up, and no call follows.
 */
export type DraftedOrAlternative = Drafted | { readonly status: 'alternative'; readonly text: string; readonly calls: number };

export async function draftSummary(options: DraftOptions & { readonly alternative: (text: string) => boolean }): Promise<DraftedOrAlternative>;
export async function draftSummary(options: DraftOptions): Promise<Drafted>;
export async function draftSummary(options: DraftOptions): Promise<DraftedOrAlternative> {
  const now = options.now ?? Date.now;
  const started = now();
  let calls = 0;
  let values = options.values;
  let checked: Checked | undefined;
  /**
   * Records how a call ended. A reply is a text made from what was read, so it is kept only for the person as they are then, and asked about again where its write waits. What a refusing look threw is given back, and
   * the call then ends without its reply.
   */
  const ended = async (end: Omit<SummaryCallEnd, 'runId'>): Promise<{ readonly error: unknown } | undefined> => {
    const { record, confirmPerson } = options;
    if (record === undefined) return undefined;
    const { replyText, ...without } = end;
    if (replyText === undefined || confirmPerson === undefined) return void (await record.afterCall(end));
    const refused = await confirmPerson().then(() => undefined, (error: unknown) => ({ error }));
    if (refused === undefined) await record.afterCall({ ...end, mayKeepText: () => confirmPerson().then(() => true, () => false) });
    else await record.afterCall({ ...without, failureKind: refused.error instanceof ExtensionRefusal ? 'access-changed' : 'error' });
    return refused;
  };
  const so = (): { readonly checked?: Checked } => (checked === undefined ? {} : { checked });
  const callLimit = Math.min(options.maxCalls, (options.repeats ?? Number.POSITIVE_INFINITY) + 1);
  while (calls < callLimit) {
    if (options.signal.aborted) throw new Error('the request was cancelled');
    const remaining = options.totalTimeoutMs - (now() - started);
    if (remaining <= 0) return { status: 'timeLimit', calls, ...so() };
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), remaining);
    const number = calls + 1;
    try {
      const sentAt = now();
      if (estimateTokens(options.instructions, values) > (options.maxInputTokens ?? NO_GUARD)) return { status: 'tooLarge', calls };
      await options.stillAllowed?.();
      await options.record?.beforeCall({ number, instructions: options.instructions, values, startedAt: new Date(sentAt) });
      try {
        // the last wait before the call is sent: a record can take long, and access lost meanwhile must send nothing
        await options.confirmPerson?.();
      } catch (error) {
        // the refusal stays the answer, also where the record cannot be closed
        await options.record?.afterCall({ number, status: 'cancelled', failureKind: error instanceof ExtensionRefusal ? 'access-changed' : 'error', durationMs: now() - sentAt, unsent: true }).catch(() => undefined);
        throw error;
      }
      if (options.signal.aborted) {
        // the client gave up while the call was being recorded: the record ends as cancelled and the provider is never asked
        await options.record?.afterCall({ number, status: 'cancelled', failureKind: 'cancelled', durationMs: now() - sentAt });
        throw new Error('the request was cancelled');
      }
      // only a call that is sent is counted
      calls = number;
      options.onCall?.(calls);
      const trace = options.trace?.({ number, instructions: options.instructions, values });
      let answer: ModelAnswer;
      let received: ModelAnswer | undefined;
      try {
        answer = await options.call.call(
          { promptId: options.prompt?.id ?? SUMMARY_PROMPT_ID, version: options.prompt?.version ?? SUMMARY_PROMPT_VERSION, instructions: options.instructions, values },
          { ...options.context, ...(trace?.runId === undefined ? {} : { runId: trace.runId }), onProviderAnswer: (returned) => void ((received = returned), trace?.received(returned)) },
          AbortSignal.any([options.signal, limit.signal]),
        );
      } catch (error) {
        trace?.end({ error, aborted: options.signal.aborted });
        // a failure to record the audit event, after the provider answered, still leaves the record of the call with what the provider returned
        const endNow = () =>
          received === undefined
            ? { number: calls, status: options.signal.aborted ? ('cancelled' as const) : ('failed' as const), failureKind: options.signal.aborted ? 'cancelled' : 'error', durationMs: now() - sentAt, ...refusedTokensOf(error) }
            : endOf(calls, received, now() - sentAt, options.signal.aborted ? 'client' : limit.signal.aborted ? 'limit' : undefined);
        const first = endNow();
        // a record that cannot be written ends the click as unavailable, whatever the failure was
        let refused = await ended(first);
        // a cancel that arrived while the record was written still marks the call
        if (first.status !== 'cancelled' && options.signal.aborted) refused = (await ended(endNow())) ?? refused;
        // access that has changed, or rules that cannot be checked, is the answer, also where an event of the call could not be stored
        throw refused !== undefined && (refused.error instanceof ExtensionRefusal || rulesFailureOf(refused.error) !== undefined) ? refused.error : error;
      }
      trace?.end({ aborted: options.signal.aborted });
      const clientGaveUp = options.signal.aborted;
      let refused = await ended(endOf(calls, answer, now() - sentAt, clientGaveUp ? 'client' : limit.signal.aborted ? 'limit' : undefined));
      // a cancel that arrived while the record was written still marks the call
      if (!clientGaveUp && options.signal.aborted) refused = (await ended(endOf(calls, answer, now() - sentAt, 'client'))) ?? refused;
      if (refused !== undefined) throw refused.error;
      if (options.signal.aborted) throw new Error('the request was cancelled');
      if (limit.signal.aborted) return { status: 'timeLimit', calls, ...so() };
      if (answer.status === 'refused') return { status: 'failed', kind: 'refused', calls, ...so() };
      if (answer.status === 'failed') return { status: 'failed', kind: FAILURE_KINDS[answer.code], calls, ...so() };
      const model = answer.model;
      const parsed = parseReply(answer.text, options.form === 'table');
      const fixed = parsed?.noDescription === undefined ? undefined : options.noDescription?.(parsed.noDescription);
      if (parsed === undefined || (parsed.noDescription !== undefined && fixed === undefined)) {
        if (options.alternative?.(answer.text) === true) return { status: 'alternative', text: answer.text, calls };
        values = `${options.values}\n\n${FORMAT_NOTE}`;
        continue;
      }
      const judged = await options.judge(parsed.sentences, AbortSignal.any([options.signal, limit.signal]), parsed.table);
      if ('refused' in judged) {
        if (judged.refused !== 'cancelled') options.onCheckRefused?.(judged.refused);
        if (options.signal.aborted) throw new Error('the request was cancelled');
        if (limit.signal.aborted) return { status: 'timeLimit', calls, ...so() };
        throw new Error('a check of the reply could not run');
      }
      checked = { kept: judged.kept.length, removed: judged.removed };
      // the part about types the mapping does not describe stands alone when every sentence was removed or one held a verdict: the answer is that sentence only
      if (fixed !== undefined && (judged.verdictFound || judged.kept.length === 0)) return { status: 'drafted', sentences: [], removed: judged.removed, calls, verdictFound: false, model, noDescription: fixed };
      if ((judged.verdictFound || judged.kept.length === 0) && calls < callLimit) {
        values = `${options.values}\n\n${judged.verdictFound ? VERDICT_NOTE : NOTHING_LEFT_NOTE}`;
        continue;
      }
      return { status: 'drafted', sentences: plainSentences(judged.kept), removed: judged.removed, calls, verdictFound: judged.verdictFound, model, ...(fixed === undefined ? {} : { noDescription: fixed }), ...(parsed.table === undefined ? {} : { table: parsed.table }) };
    } finally {
      clearTimeout(timer);
    }
  }
  return { status: 'failed', kind: 'format', calls, ...so() };
}
