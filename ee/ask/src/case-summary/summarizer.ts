import { renderForExport } from './export-render.js';
import { createHmac, randomUUID } from 'node:crypto';
import { ExtensionRefusal, type AuditResult, type AuditSink, type CaseSummarizer, type CaseSummaryAuditDetail, type CaseSummaryInput, type CaseSummaryOutcome, type SummarySentence } from '@neburyx/contracts';
import { createCheckRunner, type CheckRunner, type Judged, type RejectedSentence } from '@neburyx-kit/grounded-answers';
import { AuditUnavailableError, type AuditedModelCall } from '@neburyx/ee-ai-runtime';
import { checkTurnAccess } from '../assistant/turn-audit.js';
import { isAuditUnavailableError } from '../audit-unavailable.js';
import { canonicalText } from '../questions/canonical.js';
import { citationsOf, retrievalLine, summaryLine } from './coverage.js';
import { checkedTextOf, judgeCheck, judgedWithCuts, plainSentences } from './judge.js';
import { dataOf, withheldNamesOf } from './withheld-names.js';
import { draftSummary, type Checked } from './draft.js';
import type { SummaryInstructions } from './instructions.js';
import { storableMarkOf, templatesOf } from './notes-convert.js';
import { NOTES_WORD_LIST_VERSION } from './notes-words.js';
import { prepareSummary } from './prepare.js';
import type { SummaryRunStore } from './run-store.js';
import type { SummaryAvailability, SummarySettings } from './settings.js';
import { sealToken } from './token.js';
import type { TokenKeys } from './token-keys.js';

const SUMMARY_AUDIT_ACTION = 'ai.case-summary';

/** The action of the closing event of a click: the one event that says how it ended, beside the event of each model call. */
export const SUMMARY_CLOSING_ACTION = 'ai.case-summary.closed';

const PROMPT_ID = 'case-summary';
const PROMPT_VERSION = '1';

/** What the checks did to one reply: the sentences the model wrote, the ones kept, and the counts. Handed to an observer as copies. */
export interface ReplyObservation {
  readonly written: readonly SummarySentence[];
  readonly kept: readonly SummarySentence[];
  readonly removed: number;
  /** The sentences the checks removed, each with its reason: what the evaluation command writes only when it is asked to. */
  readonly rejected: readonly RejectedSentence[];
  readonly keysStripped: number;
  readonly keysRemoved: number;
  readonly verdictFound: boolean;
}

interface SummarizerOptions {
  readonly settings: SummarySettings;
  /** The instructions of a summary: one for every source, or for each source its own (the typology text belongs to the source's pack). */
  readonly instructions: SummaryInstructions | ((sourceId: string, hiddenNames?: readonly string[]) => SummaryInstructions);
  readonly model: () => AuditedModelCall | undefined;
  readonly audit: () => AuditSink | undefined;
  readonly tokenKeys: () => TokenKeys | undefined;
  /** The store of the record of each click; absent, no click can be made, since nothing sent to the model may go unrecorded. */
  readonly runs: () => SummaryRunStore | undefined;
  readonly availability: () => SummaryAvailability;
  readonly now?: () => number;
  /** Only the evaluation command passes this: it is told, for each reply the checks judge, what they did. It gets copies, and what it does or throws never changes the click. */
  readonly observe?: (observation: ReplyObservation) => void;
  /** Runs the checks of a reply; the extension gives one for the life of the process, so that what it measured is kept. Absent, a runner of its own is made. */
  readonly checks?: CheckRunner;
  /** Told why a check of a reply could not run; the click then ends at once. */
  readonly onCheckRefused?: (reason: 'worker-failed' | 'timeout' | 'cancelled') => void;
}

/** The investigation id as an audit event takes it: only a UUID, since the audit column is one; any other text is left out of the event, never refused. */
export const auditInvestigationOf = (investigationId: string): { readonly investigationId?: string } => (UUID_TEXT.test(investigationId) ? { investigationId } : {});

const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Thrown by the summarizer for a failure after which its closing event was already written: the cause is the original failure, which the route passes on without a second event. */
export class SummaryHandled extends Error {
  constructor(
    readonly handled: unknown,
    /** The model calls the draft had made when it ended. */
    readonly calls = 0,
  ) {
    super('the case summary ended in a failure that was recorded');
    this.name = 'SummaryHandled';
  }
}

const ELEMENTS_PURPOSE = 'neburyx.audit.summary-elements.v1';

/** The event's hash of what was named, under a key of its own made from the operator's summary key, so a reader of the trail cannot confirm a guessed stable ID by hashing it. */
export const elementsHashOf = (keys: TokenKeys, refs: { readonly entities: readonly unknown[]; readonly edges: readonly unknown[]; readonly aggregates: readonly unknown[]; readonly derived: readonly unknown[] }): string =>
  createHmac('sha256', createHmac('sha256', keys.current.bytes).update(ELEMENTS_PURPOSE).digest())
    .update(canonicalText([refs.entities, refs.edges, refs.aggregates, refs.derived]))
    .digest('hex');

export const elementCountOf = (refs: { readonly entities: readonly unknown[]; readonly edges: readonly unknown[]; readonly aggregates: readonly unknown[]; readonly derived: readonly unknown[] }): number =>
  refs.entities.length + refs.edges.length + refs.aggregates.length + refs.derived.length;

const resultOf = (outcome: CaseSummaryOutcome): AuditResult => (outcome.status === 'ok' ? 'success' : outcome.status === 'partial' ? 'partial' : outcome.status === 'tooLarge' ? 'refused' : 'failed');

/** Drafts the summary of a read view: measures the text against the size guard, then calls the model within the operator's limits. */
export function createCaseSummarizer(options: SummarizerOptions): CaseSummarizer {
  const { settings } = options;
  const instructionsOf = (sourceId: string, hiddenNames: readonly string[] | undefined): SummaryInstructions => (typeof options.instructions === 'function' ? options.instructions(sourceId, hiddenNames) : options.instructions);
  const checks = options.checks ?? createCheckRunner();
  const observeReply = (written: readonly SummarySentence[], judged: Judged): void => {
    if (options.observe === undefined) return;
    try {
      // a promise the observer returns is let go too: a rejection of it is not an unhandled one
      void Promise.resolve(options.observe(structuredClone({ written, kept: plainSentences(judged.kept), removed: judged.removed, rejected: judged.rejected, keysStripped: judged.keysStripped, keysRemoved: judged.keysRemoved, verdictFound: judged.verdictFound }))).catch(() => undefined);
    } catch {
      // an observer that fails changes nothing of the click
    }
  };
  type Who = { readonly actorId: string; readonly actorRole: CaseSummaryInput['actorRole']; readonly traceId: string; readonly request: CaseSummaryInput['request']; readonly hiddenNames?: CaseSummaryInput['hiddenNames']; readonly reading?: CaseSummaryInput['reading'] };
  /** Queues the run row of a click, with an id made here before any call, and answers what ends it: the run row first, then the closing event. The records are written after the click has gone on, and a failure to write one never fails the click. */
  async function openRun(input: Who) {
    const instructions = instructionsOf(input.request.sourceId, input.hiddenNames);
    const runs = options.runs();
    if (runs === undefined) throw new AuditUnavailableError();
    // the application queues the writes and counts and logs a failure of one; a store used without a queue that fails does not fail the click
    const stored = async (work: () => Promise<void>): Promise<void> => {
      await work().catch(() => undefined);
    };
    const runId = randomUUID();
    await stored(() =>
      runs.begin({
        id: runId,
        actorId: input.actorId,
        ...auditInvestigationOf(input.request.investigationId),
        sourceId: input.request.sourceId,
        traceId: input.traceId,
        startedAt: new Date((options.now ?? Date.now)()),
        settings: { model: settings.model, timeoutMs: settings.timeoutMs, totalTimeoutMs: settings.totalTimeoutMs, maxCalls: settings.maxCalls, maxElements: settings.maxElements, maxOutputTokens: settings.maxOutputTokens, maxInputTokens: settings.maxInputTokens },
      }),
    );
    const publish = async (calls: number, outcome: CaseSummaryAuditDetail['outcome'], result: AuditResult, checked?: Checked): Promise<void> => {
      const sink = options.audit();
      if (sink === undefined) throw new AuditUnavailableError();
      const keys = options.tokenKeys();
      const detail: CaseSummaryAuditDetail = {
        // for a person a type is hidden from, the event counts what the read returned
        elements: input.hiddenNames === undefined || input.reading === undefined ? elementCountOf(input.request) : input.reading.nodes.length + input.reading.edges.length,
        ...(keys === undefined ? {} : { elementsSha256: elementsHashOf(keys, input.request) }),
        calls,
        modelRef: settings.model,
        promptId: PROMPT_ID,
        promptVersion: PROMPT_VERSION,
        instructionsSha256: instructions.sha256,
        runId,
        outcome,
        ...(checked === undefined ? {} : { sentencesKept: checked.kept, sentencesRemoved: checked.removed }),
      };
      await sink
        .record({ actorId: input.actorId, actorRole: input.actorRole, action: SUMMARY_CLOSING_ACTION, result, sourceId: input.request.sourceId, ...auditInvestigationOf(input.request.investigationId), traceId: input.traceId, detail: { summary: detail } })
        // the sink queues the event and counts and logs a failure of it; the click does not depend on it
        .catch(() => undefined);
    };
    /** The run row ends with the outcome before the closing event says it. */
    const finalize = (calls: number, outcome: string): Promise<void> => stored(() => runs.finish(runId, outcome, calls, new Date((options.now ?? Date.now)())));
    /** `cancelled` says whether the client has given up: a click it gave up ends `cancelled`, before or after its row is written, whatever the draft was. */
    const write = async (calls: number, outcome: CaseSummaryAuditDetail['outcome'], result: AuditResult, checked?: Checked, cancelled?: () => boolean): Promise<void> => {
      const cancel = async (): Promise<never> => {
        await finalize(calls, 'cancelled');
        await publish(calls, 'cancelled', 'failed', checked).catch(() => undefined);
        throw new SummaryHandled(new Error('the request was cancelled'), calls);
      };
      if (cancelled?.() === true) return cancel();
      await finalize(calls, outcome);
      if (cancelled?.() === true) return cancel();
      await publish(calls, outcome, result, checked);
    };
    return { runId, runs, stored, finalize, publish, write };
  }

  return {
    maxElements: settings.maxElements,
    availability: options.availability,
    renderForExport(input) {
      const keys = options.tokenKeys();
      if (keys === undefined || !options.availability().available) return { status: 'refused' };
      return renderForExport(keys, input, (options.now ?? Date.now)());
    },
    async recordEarlyEnd(end) {
      const { write } = await openRun(end);
      await write(0, end.outcome, end.outcome === 'tooLarge' ? 'refused' : 'failed');
    },
    async summarize(input: CaseSummaryInput, signal: AbortSignal): Promise<CaseSummaryOutcome> {
      const call = options.model();
      if (call === undefined || options.tokenKeys() === undefined) throw new Error('the case summarizer was asked while it is not available');
      const instructions = instructionsOf(input.request.sourceId, input.hiddenNames);
      const run = await openRun(input);
      const { runId, runs, stored, finalize, publish, write } = run;
      const prepared = prepareSummary(input.reading, instructions.text, settings.maxInputTokens);
      const { confirmPerson } = input;
      const mayKeepText = confirmPerson === undefined ? undefined : () => confirmPerson().then(() => true, () => false);
      /** Whether the turn this draft is part of was stopped because a delivery of it was refused for the person's access. */
      const stoppedByRefusal = (): boolean => signal.reason instanceof ExtensionRefusal;
      const record = async (outcome: CaseSummaryOutcome, checked?: Checked): Promise<CaseSummaryOutcome> => {
        const calls = outcome.status === 'tooLarge' ? 0 : outcome.calls;
        if (stoppedByRefusal()) await write(calls, 'access-changed', 'refused', checked);
        else await write(calls, outcome.status === 'failed' ? outcome.kind : outcome.status, resultOf(outcome), checked, () => signal.aborted);
        return outcome;
      };
      if (!prepared.ready) return record(prepared.refusal);
      let callsMade = 0;
      let lastChecked: Checked | undefined;
      try {
        // built inside the failure boundary: evidence the library refuses ends the request as any unexpected failure does
        const checkedText = { ...checkedTextOf(prepared.assembled, instructions.text), withheld: withheldNamesOf(input.hiddenNames, dataOf(prepared.assembled, input.typeDescriptions)) };
        const drafted = await draftSummary({
          call,
          context: { runId, action: SUMMARY_AUDIT_ACTION, actorId: input.actorId, actorRole: input.actorRole, traceId: input.traceId, ...auditInvestigationOf(input.request.investigationId), sourceId: input.request.sourceId },
          instructions: instructions.text,
          values: prepared.assembled.text,
          record: {
            beforeCall: (call) => stored(() => runs.beginCall({ runId, number: call.number, startedAt: call.startedAt, instructionsSha256: instructions.sha256, instructionsText: call.instructions, valuesText: call.values })),
            afterCall: (end) => stored(() => runs.endCall({ runId, ...end })),
          },
        judge: async (sentences, checkSignal) => {
            const outcome = judgedWithCuts(await checks.run(judgeCheck, { sentences, text: checkedText }, { timeoutMs: settings.timeoutMs, signal: checkSignal }), checkedText);
            if (outcome.status === 'refused') return { refused: outcome.reason };
            const judged = outcome.value;
            lastChecked = { kept: judged.kept.length, removed: judged.removed };
            if (judged.rejected.length > 0) {
              // the removed sentences are text made from what was read, as the reply is
              await input.confirmPerson?.();
              await stored(() => runs.recordRemovals({ runId, number: callsMade, rejected: judged.rejected, ...(mayKeepText === undefined ? {} : { mayKeepText }) }));
            }
            observeReply(sentences, judged);
            return judged;
          },
          ...(options.onCheckRefused === undefined ? {} : { onCheckRefused: options.onCheckRefused }),
          maxCalls: Math.min(settings.maxCalls, input.maxCalls ?? settings.maxCalls),
          totalTimeoutMs: settings.totalTimeoutMs,
          signal: input.deadline === undefined ? signal : AbortSignal.any([signal, input.deadline]),
          confirmPerson: input.confirmPerson,
          onCall: (calls) => void (callsMade = calls),
          // a summary drafted inside an assistant turn is one of its model calls; asked for on its own, this does nothing
          stillAllowed: checkTurnAccess,
          ...(options.now === undefined ? {} : { now: options.now }),
        });
        if (drafted.status === 'timeLimit') return record({ status: 'timeLimit', calls: drafted.calls }, drafted.checked);
        if (drafted.status === 'failed') return record({ status: 'failed', kind: drafted.kind, calls: drafted.calls }, drafted.checked);
        // the summary sets no limit on a submission here (its size is guarded before the first call), so the drafter cannot stop it for size
        if (drafted.status === 'tooLarge') throw new Error('the draft of a summary was stopped for size');
        const coverage = { retrieval: retrievalLine(input.reading), summary: summaryLine(drafted.sentences, input.reading) };
        const checked = { kept: drafted.sentences.length, removed: drafted.removed };
        // asked before anything of the source is given: its rules may have changed while the model drafted
        await input.confirm?.();
        // the checks take time: a draft is given, and its run ends as answered, only for the person as they are after them
        await confirmPerson?.();
        if (drafted.sentences.length === 0) return record({ status: 'unsupported', removedCount: drafted.removed, coverage, sent: prepared.assembled.text, model: settings.model, calls: drafted.calls }, checked);
        const keys = options.tokenKeys();
        if (keys === undefined) throw new Error('the case summarizer was asked without a sealing key');
        const templates = templatesOf(drafted.sentences, prepared.assembled, input.reading);
        const summaryToken = sealToken(
          keys,
          {
            investigationId: input.request.investigationId,
            generatedBy: input.actorId,
            policyVersion: input.policyVersion,
            modelRef: settings.model,
            promptId: PROMPT_ID,
            promptVersion: PROMPT_VERSION,
            sentences: drafted.sentences,
            inputRefs: [...prepared.assembled.keys].map(([key, element]) => ({ key, kind: element.kind, ref: element.ref })),
            propertyValuesSent: prepared.assembled.carriesPropertyValues,
            runId,
            mask: input.request.mask === true,
            wordListVersion: NOTES_WORD_LIST_VERSION,
            templates,
          },
          (options.now ?? Date.now)(),
        );
        return record({ status: drafted.removed === 0 ? 'ok' : 'partial', sentences: drafted.sentences.map((sentence, index) => storableMarkOf(sentence, templates[index])), citations: citationsOf(drafted.sentences, prepared.assembled), coverage, removedCount: drafted.removed, sent: prepared.assembled.text, model: settings.model, calls: drafted.calls, summaryToken }, checked);
      } catch (error) {
        if (isAuditUnavailableError(error)) {
          // the click ends as unavailable: the run row says how far it got, if it can
          await finalize(callsMade, 'auditFailed').catch(() => undefined);
          throw error;
        }
        // a refusal is of the person's access, so the click ends as refused: no read failed, and the client has not given up
        const refused = error instanceof ExtensionRefusal || stoppedByRefusal();
        // a draft that ended with the caller's own time limit, while the client has not given up, ends as the time limit: the record and the event say so
        if (!refused && !signal.aborted && input.deadline?.aborted === true) return record({ status: 'timeLimit', calls: callsMade }, lastChecked);
        const ended = refused ? 'access-changed' : signal.aborted ? 'cancelled' : 'error';
        // the record of the run must end, whatever the audit does; a failure of the event alone leaves the failure the click had
        await finalize(callsMade, ended);
        await publish(callsMade, ended, refused ? 'refused' : 'failed', lastChecked).catch(() => undefined);
        throw new SummaryHandled(error, callsMade);
      }
    },
  };
}
