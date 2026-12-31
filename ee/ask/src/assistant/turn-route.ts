import {
  ASK_SAVED_PATTERN_INTENT,
  ASSISTANT_CHOICE_INVALID_SENTENCE,
  ASSISTANT_CONTINUE_INVALID_SENTENCE,
  ASSISTANT_LIMIT_SENTENCES,
  ASSISTANT_NOT_ANSWERED_SENTENCE,
  ASSISTANT_REFUSAL_SENTENCES,
  ASSISTANT_SUMMARY_INVALID_SENTENCE,
  ASSISTANT_TOO_LARGE_SENTENCE,
  ExtensionRefusal,
  assistantTurnAnswerSchema,
  assistantTurnRequestSchema,
  readViewKeys,
  type AskAnswer,
  type AskEntities,
  type AskFolder,
  type AskPatternOffer,
  type AssistantChoice,
  type AssistantFailureKind,
  type AssistantLimit,
  type AssistantRead,
  ASSISTANT_STREAM_MAX_MS,
  assistantStepMembersSchema,
  type AssistantRouterReply,
  type AssistantTurnAnswer,
  type AssistantTurnRequest,
  type AuditSink,
  type ElementRefs,
  type ExtensionLogger,
  type ExtensionRequest,
  type ExtensionRoute,
  type RecordQueue,
  sourceVersionNow,
  rethrowRulesFailure,
  rulesFailureOf,
} from '@neburyx/contracts';
import { tellableValues } from './permitted-folder.js';
import { screeningNotesOf, type VariantOf } from './screening-notes.js';
import { withTemplateTools } from './tool-templates.js';
import { gateClientOf, type FailureCode } from '@neburyx/ee-ai-runtime';
import { isAuditUnavailableError } from '../audit-unavailable.js';
import type { RefusalRecorder } from '../audit-refusal.js';
import { meaningAnswerOf } from './meaning.js';
import { bindStepDelivery, stepsOf } from './steps.js';
import { selectedKeysOf } from './selection.js';
import { buildPatternCatalog } from '../patterns/index.js';
import { coverageOf } from './coverage.js';
import { readOfAnswer } from './reads.js';
import { choiceValues, holdElements, holdMessage, holdSentBack, keysReadBack, noteGiven, noteGivenUnknown, readBackView, toldValues } from './told.js';
import { bookkeepEvent, capabilitiesOf, definitionOf, execute, patternDefinitionOf, patternOf, refusal, type Execution } from '../questions/question-routes.js';
import { canonicalText } from '../questions/canonical.js';
import { openContinueToken } from '../questions/continue-token.js';
import { issuedAccessOf, itemAccessOf, type ItemAccess } from '../questions/item-access.js';
import type { RouterInput, RouterOutcome } from './router.js';
import type { AssistantRunStore } from './run-store.js';
import { issueChoiceToken, verifyChoiceToken } from './choice-token.js';
import { checkIntentValues } from '../questions/written-values.js';
import { candidatesFor, candidatesOfReply, clarificationAnswer, roleEntityType, type Candidate } from './clarification.js';
import { followUpsOf, type FollowUp } from './follow-ups.js';
import { buildContext, canonical, namingOffered, withView, type TurnContext } from './context.js';
import { withShownKeys } from '../shown-refs.js';
import { THREAD_CONTEXT_ACTION, storeThreadDelivery } from './thread-delivery.js';
import { threadTextContext } from './thread-text-context.js';
import { ATTACHED_SUMMARY_LINE, openAttachment, type SummaryAttachment } from './summary-attachment.js';
import type { TokenKeys } from '../case-summary/token-keys.js';
import type { AssistantThreadStore } from './thread-store.js';
import type { AssistantSettings } from './settings.js';
import { verdictRefusal } from './verdict-overview.js';
import { TURN_CLOSED_ACTION, checkTurnAccess, isAccessRefusal, lookAtMade, noteResumes, noteStep, refuseUnrecorded, noteTurn, noteTurnDecision, noteTurnStarted, notePropertyValuesSent, carryProvenance, readTurnContext, readTurnText, stampProvenance, withTurnAudit } from './turn-audit.js';
import { auditConfirmation, noteChanged, openDecision, waitingAnswer, type WaitContext } from './confirmation.js';
import { AssistantPendingStoreError, type AssistantPendingStore } from './pending-store.js';
import { countWords } from './words.js';
import type { ViewInput, ViewOutcome, ViewProgress } from './view-answer.js';
import { toolRegistryOf, type LoopOutcome } from './turn-outcome.js';
import { endsTheTurn, type WrittenFrom } from './turn-thread.js';
import type { StepScope } from './tool-step.js';
import type { AgentTurnInput } from './agent-turn.js';

const TURNS_URL = '/v1/assistant/turns';
const ASK_ACTION = 'assistant.ask';
const CONTINUE_ACTION = 'assistant.continue';
const MILLISECONDS_A_SECOND = 1000;

export interface TurnRouteOptions {
  /** The application's durable writer as it is at the moment of the call; the closing events of the turn's reads are stored on it before an answer is released. */
  readonly durable: () => AuditSink | undefined;
  readonly refusals?: RefusalRecorder;
  readonly maxMessageWords: () => number | undefined;
  readonly router: () => ((input: RouterInput, signal: AbortSignal) => Promise<RouterOutcome>) | undefined;
  readonly folder: () => AskFolder | undefined;
  /** The time of a whole turn; the router and the answer are stopped when it is spent. */
  readonly totalTimeoutMs?: () => number | undefined;
  /** Only a test sets this, to end a turn by hand instead of by the clock. */
  readonly turnDeadline?: (totalMs: number) => AbortSignal;
  /** Answers from the elements in view; without it the view route gives the fixed sentence. */
  readonly viewAnswer?: () => ((input: ViewInput) => Promise<ViewOutcome>) | undefined;
  /** The view's own path under the overview's prompt: what a refusal of a verdict shows beside its fixed sentence. Absent, the refusal stands alone. */
  readonly overview?: () => ((input: ViewInput) => Promise<ViewOutcome>) | undefined;
  /** The variant of the line of a held screening, so the turn that ran it says it; absent, the plain line. */
  readonly screeningVariant?: VariantOf | undefined;
  readonly agentTurn?: () => ((input: AgentTurnInput) => Promise<LoopOutcome | undefined>) | undefined;
  readonly logger: () => ExtensionLogger | undefined;
  /** The store of the records of the turns' model calls; absent, nothing is recorded. */
  readonly runs?: () => AssistantRunStore | undefined;
  readonly runSettings?: () => AssistantSettings | undefined;
  /** The store of the threads and the queue of the records its writes go through; absent, no thread is kept. */
  readonly threads?: () => AssistantThreadStore | undefined;
  readonly records?: () => RecordQueue | undefined;
  /** How many of the person's last turns of the thread the router is shown; absent, it is shown none. */
  readonly contextTurns?: () => number | undefined;
  /** The most estimated tokens of the earlier turns' stored text the loop is given as context, or absent when the operator has turned the text off (`false`): then it is not read at all. */
  readonly contextTextTokens?: () => number | undefined;
  /** The lines of the typology the loop may offer as a tool; none, and it is not offered. */
  readonly typology?: (sourceId: string, hiddenNames?: readonly string[]) => readonly string[] | undefined;
  /** The most references an entry of the person's AI notes may hold for the notes tool to read it. */
  readonly notesMaxRefs?: () => number | undefined;
  /** The keys the summary's tokens are sealed under; absent, no summary token opens. */
  readonly summaryKeys?: () => TokenKeys | undefined;
  /** The store of the confirmations that wait for the analyst; absent, a heavy step of the loop stops the turn as Ask's heavy stop, with Continue. */
  readonly pending?: () => AssistantPendingStore | undefined;
  readonly now?: () => number;
}

/** The keyed hash of what the person typed, made with the application's signing key, so a short message cannot be confirmed by guessing; absent when the application has no key. */
const hashOf = (request: ExtensionRequest, parts: readonly unknown[]): { readonly questionHash?: string } => (request.signText === undefined ? {} : { questionHash: request.signText(canonicalText(parts)) });

const unsupported = (): ExtensionRefusal => new ExtensionRefusal({ code: 'ASK_UNSUPPORTED', reason: 'not-in-this-edition' });

const refused = (cause: Extract<AssistantTurnAnswer, { route: 'refuse' }>['cause']): AssistantTurnAnswer => ({ status: 'answered', route: 'refuse', cause, sentence: ASSISTANT_REFUSAL_SENTENCES[cause] });

const kindOf = (code: FailureCode | 'refused'): AssistantFailureKind => (code === 'timeout' ? 'timeout' : code === 'rate-limited' ? 'rate-limit' : 'service');

/** A failure of the gate's read that is the person's to retry, as the answer of a turn; every other refusal goes on as the gate gave it, as Ask gives it. */
function unavailableOf(error: unknown): AssistantTurnAnswer | undefined {
  if (!(error instanceof ExtensionRefusal)) return undefined;
  switch (error.code) {
    case 'QUERY_TIMEOUT':
      return { status: 'unavailable', kind: 'timeout', readStarted: true };
    case 'SOURCE_UNAVAILABLE':
      return { status: 'unavailable', kind: 'source-unavailable', readStarted: true };
    case 'SOURCE_BUSY':
      return { status: 'unavailable', kind: 'busy', readStarted: true };
    case 'RATE_LIMITED':
      return { status: 'unavailable', kind: 'rate-limit', readStarted: true, ...(error.retryAfterMs === undefined ? {} : { retryAfterSeconds: Math.max(1, Math.ceil(error.retryAfterMs / MILLISECONDS_A_SECOND)) }) };
    default:
      return undefined;
  }
}

/** What a turn whose time has run out answers, unless it ended on the refusal of the person's access or on a failure of the type rules, which come first. */
function timedOut(deadline: AbortSignal, error: unknown): AssistantTurnAnswer | undefined {
  return deadline.aborted && !isAccessRefusal(error) && rulesFailureOf(error) === undefined ? { status: 'unavailable', kind: 'timeout', readStarted: true } : undefined;
}

/** The text of the thread's earlier turns for the agent: the router's own lines, and the identifiers of the elements they name, which the agent's tools take as values. */
function contextForAgent(context: TurnContext): string {
  const identifiers = [...context.keys].map(([key, ref]) => `${key} = ${ref.entityType} ${ref.stableId}`);
  return identifiers.length === 0 ? context.text : `${context.text}\nIdentifiers of those elements, to give a tool as values:\n${identifiers.join('\n')}`;
}

const summaryInvalid = (): AssistantTurnAnswer => ({ status: 'summary-invalid', sentence: ASSISTANT_SUMMARY_INVALID_SENTENCE });

/** The read a turn lists for an answer Ask made itself. */
function ownReads(run: Execution, answer: AskAnswer): readonly AssistantRead[] {
  if ('refused' in answer || answer.answered.continueToken !== undefined) return [];
  const { patternName, intent, entities } = answer.answered;
  return [readOfAnswer(patternName === undefined ? 'intent' : 'pattern', patternName ?? intent, answer.answered, toldValues(run.request, run.sourceId, run.options.folder()?.intent(run.sourceId, run.intent), entities))];
}

const answeredAsk = (answer: AskAnswer, reads: readonly AssistantRead[] = [], stoppedAt?: AssistantLimit): AssistantTurnAnswer => {
  if ('refused' in answer || answer.answered.continueToken !== undefined) return { status: 'answered', route: 'ask', answer };
  const { result } = answer.answered;
  return { status: 'answered', route: 'ask', answer, reads: [...reads], coverage: coverageOf(result), ...(stoppedAt === undefined ? {} : { stoppedAt }) };
};

/** The answer of a turn for what the view answer came to; every exit has one. */
function viewTurn(outcome: ViewOutcome): AssistantTurnAnswer {
  switch (outcome.status) {
    case 'answered':
      return outcome.answer;
    case 'unsupported':
      return { status: 'not-answered', route: 'view', sentence: ASSISTANT_NOT_ANSWERED_SENTENCE };
    case 'no-description':
      return { status: 'no-description', route: 'view', sentence: outcome.sentence, names: [...outcome.names] };
    case 'summary-invalid':
      return summaryInvalid();
    case 'invalid-keys':
      throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: 'view-keys' });
    case 'cancelled':
      throw new Error('the request was cancelled');
    case 'stopped':
      if (outcome.because === 'input') return { status: 'too-large', sentence: ASSISTANT_TOO_LARGE_SENTENCE };
      return { status: 'unavailable', kind: outcome.because === 'deadline' ? 'timeout' : 'service', readStarted: outcome.readStarted };
    case 'failed':
      return { status: 'unavailable', kind: outcome.kind, readStarted: outcome.readStarted };
    default: {
      const unreachable: never = outcome;
      return unreachable;
    }
  }
}

/** The candidates of a clarification with the title the analyst sees: an element only the view holds was keyed by its id, so its title is read through the gate, masked as this message asks. */
async function titledFromView(candidates: readonly Candidate[], context: TurnContext, body: { readonly investigationId: string; readonly sourceId: string; readonly mask?: boolean | undefined }, request: ExtensionRequest, readElements: ExtensionRequest['readElements'], signal: AbortSignal): Promise<readonly Candidate[]> {
  const viewKeys = new Set([...(context.fromView ?? [])].flatMap((key) => context.keys.get(key) ?? []).map(canonical));
  const wanted = candidates.filter((candidate) => viewKeys.has(canonical(candidate.ref)));
  if (wanted.length === 0 || readElements === undefined) return candidates;
  await request.confirmPerson?.();
  const reading = await readElements({ investigationId: body.investigationId, sourceId: body.sourceId, mask: body.mask === true, signal }, { entities: wanted.map((candidate) => candidate.ref), edges: [], aggregates: [], derived: [] });
  return candidates.flatMap((candidate) => {
    if (!wanted.includes(candidate)) return [candidate];
    const node = reading.nodes.find((read) => read.ref.sourceId === candidate.ref.sourceId && read.ref.entityType === candidate.ref.entityType && read.ref.stableId === candidate.ref.stableId);
    return node === undefined ? [] : [{ ref: candidate.ref, title: node.display.title, type: node.display.type }];
  });
}

/** The values of an `ask` reply: the typed ones, and for each role the router named by a key of the context the stable ID of that key's element; or the roles whose key names nothing of this turn's context. */
function entitiesOfReply(reply: Extract<AssistantRouterReply, { route: 'ask' }>, context: TurnContext | undefined, entityTypeOf: (role: string) => string | undefined = () => undefined): { readonly entities: AskEntities; readonly unheld?: undefined } | { readonly entities: AskEntities; readonly unheld: readonly string[] } {
  const named = Object.entries(reply.elements ?? {});
  const resolved: Record<string, string> = { ...reply.entities };
  const unheld: string[] = [];
  for (const [role, key] of named) {
    const ref = context?.keys.get(key);
    const wanted = entityTypeOf(role);
    // a key of an element of another entity type than the role takes names nothing for it
    if (ref === undefined || (wanted !== undefined && ref.entityType !== wanted)) unheld.push(role);
    else resolved[role] = ref.stableId;
  }
  return unheld.length === 0 ? { entities: resolved } : { entities: resolved, unheld };
}

/** The values of a clarification's other roles: the typed ones, and each role named by a key of the context as the stable ID of that key's element. */
function othersOfClarify(reply: Extract<AssistantRouterReply, { route: 'clarify' }>, context: TurnContext | undefined): AskEntities {
  const resolved: Record<string, string> = { ...reply.entities };
  for (const [role, key] of Object.entries(reply.elements ?? {})) {
    const ref = context?.keys.get(key);
    if (ref !== undefined) resolved[role] = ref.stableId;
  }
  return resolved;
}

/** What a loop that ran steps answers: the answer of its last read, the confirmation a heavy step waits for, the stop of a limit, or the fixed sentence of a request that did not fit. A turn that went on after a decision always has an answer. */
async function loopAnswer(outcome: LoopOutcome, route: 'ask' | 'view', onWaiting: (waiting: Extract<LoopOutcome, { kind: 'waiting' }>) => Promise<AssistantTurnAnswer>, variantOf: VariantOf | undefined, resumed = false): Promise<AssistantTurnAnswer | undefined> {
  const answer = await loopAnswerOf(outcome, route, onWaiting, resumed);
  const notes = 'screenings' in outcome ? screeningNotesOf(outcome.screenings, variantOf) : {};
  // the turn points to every screening it ran: an answer that cites a read, and a limit, carry them; a confirmation carries them itself
  return answer !== undefined && 'screenings' in notes && (answer.status === 'limit' || answer.status === 'not-answered' || answer.status === 'no-description' || (answer.status === 'answered' && ('blocks' in answer || 'answer' in answer || answer.route === 'refuse'))) ? carryProvenance(answer, { ...answer, ...notes } as AssistantTurnAnswer) : answer;
}

async function loopAnswerOf(outcome: LoopOutcome, route: 'ask' | 'view', onWaiting: (waiting: Extract<LoopOutcome, { kind: 'waiting' }>) => Promise<AssistantTurnAnswer>, resumed = false): Promise<AssistantTurnAnswer | undefined> {
  switch (outcome.kind) {
    case 'finished':
      return resumed || outcome.steps > 1 || outcome.stoppedAt !== undefined ? answeredAsk({ answered: outcome.answer }, outcome.reads, outcome.stoppedAt) : undefined;
    case 'waiting':
      return onWaiting(outcome);
    case 'misfit':
      // the refusal of a value that does not fit, with the reads the earlier steps made: no limit, and no answer of those steps
      return { status: 'answered', route: 'ask', answer: { refused: outcome.refused }, ...(outcome.reads.length === 0 ? {} : { reads: [...outcome.reads] }) };
    case 'limit':
      return { status: 'limit', limit: outcome.limit, sentence: ASSISTANT_LIMIT_SENTENCES[outcome.limit], reads: [...outcome.reads] };
    case 'blocks':
      return stampProvenance({ status: 'answered', route, blocks: [...outcome.answer.blocks], citations: outcome.answer.citations, coverage: outcome.answer.coverage, model: outcome.answer.model, calls: outcome.calls, steps: outcome.steps, reads: [...outcome.reads], ...(outcome.answer.noDescription === undefined ? {} : { noDescription: outcome.answer.noDescription }), ...(outcome.answer.pointer === undefined ? {} : { pointer: outcome.answer.pointer }), ...(outcome.answer.lastCallNote === undefined ? {} : { lastCallNote: outcome.answer.lastCallNote }), ...(outcome.stoppedAt === undefined ? {} : { stoppedAt: outcome.stoppedAt }) }, outcome.answer.provenance);
    case 'no-description':
      return { status: 'no-description', route, sentence: outcome.sentence, names: [...outcome.names] };
    case 'unsupported':
      return { status: 'not-answered', route, sentence: ASSISTANT_NOT_ANSWERED_SENTENCE };
    case 'failed':
      return { status: 'unavailable', kind: outcome.why, readStarted: true };
    case 'ended':
      return { status: 'answered', route: 'refuse', cause: 'unplaced', sentence: ASSISTANT_REFUSAL_SENTENCES.unplaced };
    default: {
      const unreachable: never = outcome;
      return unreachable;
    }
  }
}

async function runAndAnswer(run: Execution, followUps?: (answer: AskAnswer) => readonly FollowUp[], after?: (answer: AskAnswer) => Promise<AssistantTurnAnswer | undefined>): Promise<AssistantTurnAnswer> {
  if (run.request.signal.aborted) throw new Error('the request was cancelled');
  const intent = run.options.folder()?.intent(run.sourceId, run.intent);
  const kind = run.intent === ASK_SAVED_PATTERN_INTENT ? 'pattern' : 'intent';
  // the router names the intent: one the source does not have is not told before it is refused
  if (intent !== undefined || kind === 'pattern') stepsOf(run.request).reading(run.intent, intent?.label, toldValues(run.request, run.sourceId, intent, tellableValues(intent, run.entities, run.request.hiddenTypes?.(run.sourceId)) ?? {}), kind);
  await stepsOf(run.request).settled();
  try {
    const answer = await execute(run);
    holdElements(run.request, answer);
    const turn = answeredAsk(answer, ownReads(run, answer));
    // the read the answer lists is told to a streamed turn as soon as it has finished, before the loop that may go on from it (which does not tell it again)
    if (turn.status === 'answered' && turn.route === 'ask' && turn.reads?.[0] !== undefined) stepsOf(run.request).readDone({ ...turn.reads[0], ...(turn.reads[0].kind === 'intent' && intent?.label !== undefined ? { label: intent.label } : {}) });
    const looped = after === undefined ? undefined : await after(answer);
    if (looped !== undefined) return looped;
    const chips = followUps?.(answer) ?? [];
    return turn.status === 'answered' && turn.route === 'ask' && chips.length > 0 ? { ...turn, followUps: chips.map((chip) => ({ titles: [...chip.titles], choice: chip.choice })) } : turn;
  } catch (error) {
    const unavailable = unavailableOf(error);
    if (unavailable === undefined) throw error;
    return unavailable;
  }
}

export function createAssistantTurnRoute(options: TurnRouteOptions): ExtensionRoute {
  const runOptions = { folder: options.folder, runs: () => undefined, logger: options.logger, durable: options.durable, ...(options.refusals === undefined ? {} : { refusals: options.refusals }), ...(options.now === undefined ? {} : { now: options.now }), ...(options.typology === undefined ? {} : { typology: options.typology }), ...(options.notesMaxRefs === undefined ? {} : { notesMaxRefs: options.notesMaxRefs }) };

  /** The last turns of this person's thread as the router is shown them, read again through the gate; a failure of the gate's read is the caller's to answer. */
  async function contextOf(body: { readonly sourceId: string; readonly investigationId: string; readonly mask?: boolean | undefined }, readElements: ExtensionRequest['readElements'], signal: AbortSignal): Promise<TurnContext | undefined> {
    const limit = options.contextTurns?.();
    if (limit === undefined || readElements === undefined) return undefined;
    const folder = withTemplateTools(options.folder());
    const turns = namingOffered(await readTurnContext(limit), (intent) => intent === ASK_SAVED_PATTERN_INTENT || folder?.intent(body.sourceId, intent) !== undefined);
    return buildContext({ turns, sourceId: body.sourceId, read: (refs) => readElements({ investigationId: body.investigationId, sourceId: body.sourceId, mask: body.mask === true, signal }, refs) });
  }

  /**
   * The text of the person's last turns for the loop, unless the operator has turned it off: the thread as a read of it presents it under this message's mask, each bound value read again through the gate under that mask. Absent when it is off (nothing is read),
   * when there is none, or when the thread cannot be read; a failure of the gate's read is the caller's to answer.
   */
  async function storedTextOf(request: ExtensionRequest, body: Extract<AssistantTurnRequest, { message: string }>, signal: AbortSignal): Promise<string | undefined> {
    const maxTokens = options.contextTextTokens?.();
    const limit = options.contextTurns?.();
    const { readElements } = request;
    if (maxTokens === undefined || limit === undefined || readElements === undefined) return undefined;
    signal.throwIfAborted();
    const versionNow = (): string | undefined => {
      try {
        return request.sensitivityVersion?.(body.sourceId);
      } catch {
        return undefined;
      }
    };
    let presentedUnder: string | undefined;
    let from: Parameters<WrittenFrom>[0] = [];
    const thread = await readTurnText(limit, body.mask === true, () => (presentedUnder = versionNow()), (refs) => (from = refs));
    if (thread === undefined) return undefined;
    await request.confirmPerson?.();
    const text = await threadTextContext({ thread, sourceId: body.sourceId, maxTokens, read: (refs) => readElements({ investigationId: body.investigationId, sourceId: body.sourceId, mask: body.mask === true, signal }, refs) });
    // a request that ended, or a time that ran out, while the elements were read ends the turn; and a mapping whose sensitivity changed while they were read gives no text, since what was presented may no longer be what the panel would show
    signal.throwIfAborted();
    if (versionNow() !== presentedUnder) return undefined;
    if (text === undefined) return undefined;
    // the stored text is sent to the provider with no fresh gate read: its delivery is stored first, and a turn whose event cannot be stored sends none of it
    await storeThreadDelivery(options.durable, request, THREAD_CONTEXT_ACTION, { id: body.investigationId, sourceId: body.sourceId });
    // the text holds what the analyst was shown, which may be the value of a property
    notePropertyValuesSent(true);
    if (from === undefined) noteGivenUnknown(request);
    else noteGiven(request, from);
    return text;
  }

  /**
   * The values the person wrote for the roles of an intent, looked up through the gate before the intent runs (or a choice is offered): Ask's refusal for the first that is not an element of the type its role needs, or undefined
   * when every one fits. The lookup is a read of the turn under its time bound; a read that fails ends the turn as any read of it does.
   */
  async function writtenValuesRefusal(request: ExtensionRequest, body: { readonly sourceId: string; readonly mask?: boolean | undefined }, intentName: string, written: AskEntities, signal: AbortSignal, deadline: AbortSignal): Promise<AssistantTurnAnswer | undefined> {
    const { readSourceElements, typeDescriptions } = gateClientOf(request);
    const intent = options.folder()?.intent(body.sourceId, intentName);
    if (intent === undefined || Object.keys(written).length === 0) return undefined;
    await request.confirmPerson?.();
    try {
      const refusal = await checkIntentValues({ sourceId: body.sourceId, mask: body.mask === true, signal, intent, written, descriptions: typeDescriptions?.(body.sourceId), hidden: request.hiddenTypes?.(body.sourceId), readSource: readSourceElements });
      return refusal === undefined ? undefined : answeredAsk(refusal);
    } catch (error) {
      if (isAuditUnavailableError(error)) throw refuseUnrecorded(error);
      if (request.signal.aborted) throw new Error('the request was cancelled');
      const unavailable = unavailableOf(error) ?? timedOut(deadline, error);
      if (unavailable === undefined) throw error;
      return unavailable;
    }
  }

  /** A key the router named that is not an element of the context: the elements it may mean, as a clarification, or the fixed refusal when there are none or more than one role is in doubt. */
  async function clarifyUnheld(request: ExtensionRequest, access: ItemAccess, reply: Extract<AssistantRouterReply, { route: 'ask' }>, unheld: readonly string[], others: AskEntities, context: TurnContext | undefined, body: Extract<AssistantTurnRequest, { message: string }>, readElements: ExtensionRequest['readElements'], signal: AbortSignal): Promise<AssistantTurnAnswer> {
    const [role] = unheld;
    const intent = options.folder()?.intent(body.sourceId, reply.intent);
    const entityType = role === undefined || unheld.length > 1 || intent === undefined ? undefined : roleEntityType(intent, role);
    if (entityType === undefined) return refused('unplaced');
    const view = readViewKeys(body.viewElementKeys, body.sourceId);
    const read = (refs: ElementRefs) => (readElements === undefined ? Promise.resolve({ nodes: [], edges: [], unresolved: 0, omitted: false, notRetrieved: { value: 0, quality: 'exact' as const, scope: 'coverage' }, uncounted: 0 }) : readElements({ investigationId: body.investigationId, sourceId: body.sourceId, mask: body.mask === true, signal }, refs));
    await request.confirmPerson?.();
    const candidates = await candidatesFor({ entityType, context, viewEntities: view.ok ? view.refs.entities : [], read });
    return candidates.length === 0 || role === undefined ? refused('unplaced') : clarificationAnswer(candidates, choicesOf(request, access, body, reply.intent, role, others, Object.keys(reply.elements ?? {}).filter((held) => held in others)));
  }

  /** Seals what a choice or a follow-up sends: the intent, the roles whose value is an element, the values, and the token that binds them to this person, investigation, intent definition, masking and access. */
  function sealOf(request: ExtensionRequest, access: ItemAccess, body: { readonly sourceId: string; readonly investigationId: string; readonly mask?: boolean | undefined }): (intentName: string, roles: readonly string[], entities: AskEntities) => AssistantChoice {
    const { signText } = capabilitiesOf(request);
    return (intentName, roles, entities) => {
      const found = options.folder()?.intent(body.sourceId, intentName);
      const binding = { principalId: request.principalId, sourceId: body.sourceId, investigationId: body.investigationId, intent: intentName, definition: found === undefined ? '' : definitionOf(found), roles, entities, mask: body.mask === true, access };
      return { intent: intentName, roles: [...roles], entities, choiceToken: issueChoiceToken(signText, binding, (options.now ?? Date.now)()) };
    };
  }

  /** What each candidate of a clarification sends when it is picked: the values with the candidate's own for the role, and the roles that are elements. */
  function choicesOf(request: ExtensionRequest, access: ItemAccess, body: { readonly sourceId: string; readonly investigationId: string; readonly mask?: boolean | undefined }, intentName: string, role: string, others: AskEntities, elementRoles: readonly string[]): (candidate: Candidate) => AssistantChoice {
    const seal = sealOf(request, access, body);
    return (candidate) => seal(intentName, [role, ...elementRoles], { ...others, [role]: candidate.ref.stableId });
  }

  /** The follow-ups of an answered Ask turn: other template questions of the folder the elements of the answer can be put to, each sealed. */
  function followUpsFor(request: ExtensionRequest, access: ItemAccess, body: { readonly sourceId: string; readonly investigationId: string; readonly mask?: boolean | undefined }): (answer: AskAnswer) => readonly FollowUp[] {
    const seal = sealOf(request, access, body);
    return (answer) => followUpsOf({ answer, folder: options.folder(), sourceId: body.sourceId, seal });
  }

  /** A choice of a clarification or a follow-up: the token is checked against exactly what it binds, each element it fills is read again through the gate, and only then the intent runs, with no model call. */
  async function choiceTurn(request: ExtensionRequest, access: ItemAccess, body: Extract<AssistantTurnRequest, { choice: unknown }>, readElements: ExtensionRequest['readElements'], signal: AbortSignal, deadline: AbortSignal): Promise<AssistantTurnAnswer> {
    const { choice } = body;
    const found = options.folder()?.intent(body.sourceId, choice.intent);
    const invalid: AssistantTurnAnswer = { status: 'choice-invalid', sentence: ASSISTANT_CHOICE_INVALID_SENTENCE };
    if (found === undefined || readElements === undefined || new Set(choice.roles).size !== choice.roles.length) return invalid;
    const wanted: { readonly sourceId: string; readonly entityType: string; readonly stableId: string }[] = [];
    for (const role of choice.roles) {
      const entityType = roleEntityType(found, role);
      const value = choice.entities[role];
      if (entityType === undefined || value === undefined || !found.parameters.includes(role)) return invalid;
      wanted.push({ sourceId: body.sourceId, entityType, stableId: value });
    }
    const binding = { principalId: request.principalId, sourceId: body.sourceId, investigationId: body.investigationId, intent: choice.intent, definition: definitionOf(found), roles: choice.roles, entities: choice.entities, mask: body.mask === true, access };
    if (!verifyChoiceToken(capabilitiesOf(request).signText, choice.choiceToken, binding, (options.now ?? Date.now)())) return invalid;
    let reading;
    try {
      reading = await readElements({ investigationId: body.investigationId, sourceId: body.sourceId, mask: body.mask === true, signal }, { entities: wanted, edges: [], aggregates: [], derived: [] });
    } catch (error) {
      if (request.signal.aborted) throw new Error('the request was cancelled');
      const unavailable = unavailableOf(error) ?? timedOut(deadline, error);
      if (unavailable === undefined) throw error;
      return unavailable;
    }
    if (!wanted.every((ref) => reading.nodes.some((node) => node.ref.entityType === ref.entityType && node.ref.stableId === ref.stableId))) return invalid;
    holdElements(request, reading);
    holdSentBack(request, choice.entities);
    return runAndAnswer({ request, capabilities: capabilitiesOf(request), options: runOptions, sourceId: body.sourceId, mask: body.mask === true, intent: choice.intent, entities: choice.entities, keyedRoles: choice.roles, continuing: false, action: ASK_ACTION, investigationId: body.investigationId, access }, followUpsFor(request, access, body));
  }
  /** The continue of a heavy stop finds a catalog template that a tool step of the loop ran, which the router's own `ask` reply never does. */
  const continueOptions = { ...runOptions, folder: () => withTemplateTools(options.folder()) };

  async function continueTurn(request: ExtensionRequest, access: ItemAccess, body: AssistantTurnRequest, asked: Extract<AssistantTurnRequest, { continue: unknown }>['continue']): Promise<AssistantTurnAnswer> {
    const capabilities = capabilitiesOf(request);
    const mask = body.mask === true;
    // as on Ask's own continue, the token is shown to be the person's own before any saved item is read for it
    const issuedFor = openContinueToken(capabilities.signText, asked.continueToken, { principalId: request.principalId, sourceId: body.sourceId, intent: asked.intent, entities: asked.entities, mask, access, investigationId: body.investigationId }, (options.now ?? Date.now)());
    let offer: AskPatternOffer | undefined;
    let definition: string | undefined;
    if (asked.intent === ASK_SAVED_PATTERN_INTENT) {
      const { findPattern } = gateClientOf(request);
      if (findPattern === undefined) throw unsupported();
      if (issuedFor !== undefined) offer = await patternOf(findPattern, body.sourceId, asked.entities);
      definition = offer === undefined ? undefined : patternDefinitionOf(offer);
    } else if (issuedFor !== undefined) {
      const found = continueOptions.folder()?.intent(body.sourceId, asked.intent);
      definition = found === undefined ? undefined : definitionOf(found);
    }
    if (definition === undefined || issuedFor?.(definition) !== true) {
      await bookkeepEvent(continueOptions, request, CONTINUE_ACTION, body.sourceId, { kind: 'template', outcome: 'refused', cause: 'continue-invalid' });
      return { status: 'continue-invalid', sentence: ASSISTANT_CONTINUE_INVALID_SENTENCE };
    }
    holdSentBack(request, asked.entities);
    return runAndAnswer({ request, capabilities, options: continueOptions, sourceId: body.sourceId, mask, intent: asked.intent, entities: asked.entities, continuing: true, action: CONTINUE_ACTION, investigationId: body.investigationId, access, ...(offer === undefined ? {} : { offer }) }, followUpsFor(request, access, body));
  }

  /** The fingerprint of the definition of a tool a plan waits on, as the continue of Ask binds it: a folder intent or catalog template by its definition, a saved pattern by its id and version. */
  async function definitionOfTool(request: ExtensionRequest, sourceId: string, tool: string, values: Readonly<Record<string, string>>): Promise<string | undefined> {
    const found = continueOptions.folder()?.intent(sourceId, tool);
    if (found !== undefined) return definitionOf(found);
    const { findPattern } = gateClientOf(request);
    if (findPattern === undefined) return undefined;
    const offer = await patternOf(findPattern, sourceId, { pattern: tool, ...values });
    return offer === undefined ? undefined : patternDefinitionOf(offer);
  }

  /** What a turn that waits for a confirmation needs to keep it; a heavy step with no store to keep it in stops the turn as Ask's heavy stop does. */
  function waitingOf(request: ExtensionRequest, access: ItemAccess, body: { readonly sourceId: string; readonly investigationId: string; readonly mask?: boolean | undefined; readonly viewElementKeys: readonly string[] }, message: string, startedAt: number, form?: 'table'): (waiting: Extract<LoopOutcome, { kind: 'waiting' }>) => Promise<AssistantTurnAnswer> {
    return (waiting) => {
      const store = options.pending?.();
      if (store === undefined) return Promise.resolve(answeredAsk({ answered: waiting.wait.answer }));
      const ctx: WaitContext = { ...(form === undefined ? {} : { form }), request, sourceId: body.sourceId, investigationId: body.investigationId, mask: body.mask === true, access, message, viewElementKeys: body.viewElementKeys, startedAt, now: options.now ?? Date.now, store, ...(options.screeningVariant === undefined ? {} : { variantOf: options.screeningVariant }), definitionOf: (tool, values) => definitionOfTool(request, body.sourceId, tool, values) };
      return waitingAnswer(ctx, waiting);
    };
  }

  /** The turn answered by the deepagents turn from the start; undefined when none is configured or it cannot start, and the route goes on as it did before it. */
  async function agentAnswer(request: ExtensionRequest, access: ItemAccess, body: Extract<AssistantTurnRequest, { message: string }>, run: { readonly viewKeys: readonly string[]; readonly route: 'ask' | 'view'; readonly callsUsed: number; readonly startedAt: number; readonly deadline: AbortSignal; readonly context: TurnContext | undefined; readonly patterns: StepScope['patterns']; readonly form?: 'table'; readonly askedTypes?: readonly string[] }): Promise<AssistantTurnAnswer | undefined> {
    const agent = options.agentTurn?.();
    if (agent === undefined) return undefined;
    if (request.principalRole !== 'administrator' && request.principalRole !== 'investigator') throw new ExtensionRefusal({ code: 'ACCESS_DENIED' });
    const contextTypes = run.context === undefined ? undefined : [...new Set([...run.context.keys.values()].map((ref) => ref.entityType))];
    const scope = { request, capabilities: capabilitiesOf(request), options: runOptions, action: ASK_ACTION, sourceId: body.sourceId, mask: body.mask === true, investigationId: body.investigationId, viewElementKeys: run.viewKeys, ...(run.form === undefined ? {} : { form: run.form }), ...(run.askedTypes === undefined ? {} : { askedTypes: run.askedTypes }), ...(contextTypes === undefined ? {} : { contextTypes }), ...(run.patterns === undefined ? {} : { patterns: run.patterns }) };
    try {
      const stored = await storedTextOf(request, body, AbortSignal.any([request.signal, run.deadline]));
      const context = run.context === undefined ? stored : stored === undefined ? contextForAgent(run.context) : `${contextForAgent(run.context)}\n\n${stored}`;
      noteGiven(request, run.context?.keys.values() ?? []);
      const looped = await agent({ scope, route: run.route, message: body.message, deadline: run.deadline, startedAt: run.startedAt, callsUsed: run.callsUsed, ...(context === undefined ? {} : { context }) });
      if (looped === undefined) return undefined;
      const turn = await loopAnswer(looped, run.route, waitingOf(request, access, body, body.message, run.startedAt, run.form), options.screeningVariant);
      // an answer of the ask route that rests on a read of one of the folder's questions carries the follow-ups of Ask's own answer to that read
      if (turn?.status === 'answered' && turn.route === 'ask' && 'blocks' in turn && run.route === 'ask' && looped.kind === 'blocks' && looped.askAnswer !== undefined) {
        const chips = followUpsFor(request, access, body)({ answered: looped.askAnswer });
        if (chips.length > 0) return carryProvenance(turn, { ...turn, followUps: chips.map((chip) => ({ titles: [...chip.titles], choice: chip.choice })) });
      }
      return turn ?? undefined;
    } catch (error) {
      if (isAuditUnavailableError(error)) throw refuseUnrecorded(error);
      if (request.signal.aborted) throw new Error('the request was cancelled');
      const unavailable = unavailableOf(error) ?? timedOut(run.deadline, error);
      if (unavailable === undefined) throw error;
      return unavailable;
    }
  }

  /** A new message drops the confirmation the person was waiting on: the step can never run. A store that cannot be reached never blocks the message. */
  async function dropWaiting(request: ExtensionRequest, body: { readonly sourceId: string; readonly investigationId: string }): Promise<void> {
    const store = options.pending?.();
    if (store === undefined) return;
    const now = options.now ?? Date.now;
    try {
      // a message that will be refused leaves the confirmation waiting
      const dropped = await store.drop(request.principalId, now(), () => request.confirmBeforeKeeping?.());
      if (dropped === undefined) return;
      noteChanged(request, store, { taken: dropped.id }, dropped, now);
      await auditConfirmation(request, dropped, 'replaced');
    } catch (error) {
      if (!(error instanceof AssistantPendingStoreError)) throw error;
      // the old row stays until it expires, usable only by the same person
    }
  }

  /** The decision of the analyst on a waiting confirmation: verified, claimed once, and then the turn goes on, or ends if it was a cancel. */
  async function confirmationTurn(request: ExtensionRequest, access: ItemAccess, body: Extract<AssistantTurnRequest, { confirmation: unknown }>, signal: AbortSignal): Promise<AssistantTurnAnswer> {
    const store = options.pending?.();
    if (store === undefined) throw unsupported();
    const now = options.now ?? Date.now;
    const mask = body.mask === true;
    // what a decision needs is checked before the confirmation is claimed, so a missing loop never uses it up
    const agent = options.agentTurn?.();
    if (agent === undefined) return { status: 'unavailable', kind: 'service', readStarted: false };
    const { patterns } = gateClientOf(request);
    const catalogued = async () => {
      const listing = patterns === undefined ? undefined : await patterns(body.sourceId);
      const built = listing === undefined ? undefined : buildPatternCatalog(listing);
      const scope = { request, capabilities: capabilitiesOf(request), options: runOptions, action: ASK_ACTION, sourceId: body.sourceId, mask, investigationId: body.investigationId, viewElementKeys: body.viewElementKeys, ...(built === undefined || listing === undefined ? {} : { patterns: { built, listing } }) };
      return { scope, registry: toolRegistryOf(scope, body.viewElementKeys.length > 0) };
    };
    // the saved patterns are read once, and only for a plan that has been shown to be the person's own
    let loaded: ReturnType<typeof catalogued> | undefined;
    const saved = () => (loaded ??= catalogued());
    const decided = await openDecision({ request, sourceId: body.sourceId, investigationId: body.investigationId, mask, access, now, store, definitionOf: (tool, values) => definitionOfTool(request, body.sourceId, tool, values), toolAvailable: async (tool) => (await saved()).registry.find(tool)?.available === true }, body);
    if (decided.kind === 'answer') return decided.answer;
    const { plan } = decided;
    holdMessage(request, body.message);
    // the card named every value of the step that waits, or it was not offered
    holdSentBack(request, plan.wait.values);
    noteTurn({ route: 'ask' });
    if (plan.runId !== undefined) noteResumes(plan.runId);
    const route: 'ask' | 'view' = plan.fromView ? 'view' : 'ask';
    const total = options.totalTimeoutMs?.();
    // the time of the wait does not count: the turn has the time it had left when it stopped
    const remaining = total === undefined ? undefined : total - plan.counters.elapsedMs;
    const deadline = remaining === undefined ? new AbortController().signal : remaining <= 0 ? AbortSignal.abort() : (options.turnDeadline ?? AbortSignal.timeout)(remaining);
    const startedAt = now() - plan.counters.elapsedMs;
    try {
      // the thread and the view only say which elements a line may name, and the confirmation is spent: a read of them that fails leaves names out, and only a refusal that is the turn's own ends it
      const unread = (error: unknown): undefined => {
        if (endsTheTurn(error) || request.signal.aborted) throw error;
        return undefined;
      };
      const signalOfReads = AbortSignal.any([request.signal, deadline]);
      const context = await contextOf(body, request.readElements, signalOfReads).catch(unread);
      const viewed = readViewKeys(body.viewElementKeys, body.sourceId);
      const { readElements } = request;
      const read = readElements === undefined ? undefined : (refs: ElementRefs) => readElements({ investigationId: body.investigationId, sourceId: body.sourceId, mask, signal: signalOfReads }, refs);
      const view = viewed.ok ? await readBackView(request, body.sourceId, viewed.refs, read).catch(unread) : undefined;
      holdElements(request, [view ?? {}, ...(context?.keys.values() ?? [])]);
      const viewElementKeys = keysReadBack(request, body.sourceId, body.viewElementKeys, view ?? { entities: [], edges: [], aggregates: [], derived: [] });
      const resumeScope = { ...(await saved()).scope, viewElementKeys, ...(plan.form === undefined ? {} : { form: plan.form }) };
      const resumed = { scope: resumeScope, route, message: body.message, deadline: AbortSignal.any([deadline, signal]), startedAt, callsUsed: plan.counters.calls, resume: decided.resume };
      const looped = await agent(resumed);
      if (looped === undefined) return { status: 'unavailable', kind: 'service', readStarted: true };
      return (await loopAnswer(looped, route, waitingOf(request, access, body, body.message, startedAt, plan.form), options.screeningVariant, true)) ?? { status: 'unavailable', kind: 'service', readStarted: true };
    } catch (error) {
      if (isAuditUnavailableError(error)) throw refuseUnrecorded(error);
      if (request.signal.aborted) throw new Error('the request was cancelled');
      const unavailable = unavailableOf(error) ?? timedOut(deadline, error);
      if (unavailable === undefined) throw error;
      return unavailable;
    }
  }

  async function confirmSource(request: ExtensionRequest, sourceId: string): Promise<void> {
    await gateClientOf(request).sourceReadable?.(sourceId);
  }

  return {
    method: 'POST',
    url: TURNS_URL,
    refusalAction: TURN_CLOSED_ACTION,
    permission: 'principal',
    capability: 'ai',
    oneDecision: true,
    requestSchema: assistantTurnRequestSchema,
    responseSchema: assistantTurnAnswerSchema,
    answerTags: 'body',
    stream: { events: { step: assistantStepMembersSchema }, maxMs: ASSISTANT_STREAM_MAX_MS },
    handler: withTurnAudit({ logger: options.logger, durable: options.durable, ...(options.refusals === undefined ? {} : { refusals: options.refusals }), ...(options.runs === undefined ? {} : { runs: options.runs }), ...(options.runSettings === undefined ? {} : { settings: options.runSettings }), ...(options.threads === undefined ? {} : { threads: options.threads }), ...(options.records === undefined ? {} : { records: options.records }), ...(options.now === undefined ? {} : { now: options.now }) }, async (request: ExtensionRequest): Promise<AssistantTurnAnswer> => {
      const answer = await turnAnswer(request);
      await lookAtMade(answer, async () => {
        // a withheld part ends the turn, whatever answer it reached
        await stepsOf(request).settled();
        // asked after the last read and model call, before the answer is released or stored: nothing made under another access leaves, and nothing of a source whose rules changed while the model answered
        await checkTurnAccess();
        await confirmSource(request, assistantTurnRequestSchema.parse(request.body).sourceId);
      });
      return answer;
    }),
  };

  async function turnAnswer(request: ExtensionRequest): Promise<AssistantTurnAnswer> {
    const { sourceReadable, investigationReadable, investigationAnchor, patterns, readElements, typeDescriptions: describe } = gateClientOf(request);
    const router = options.router();
    if (sourceReadable === undefined || investigationReadable === undefined || router === undefined) throw unsupported();
    const startedAt = (options.now ?? Date.now)();
    const total = options.totalTimeoutMs?.();
    const deadline = total === undefined ? new AbortController().signal : (options.turnDeadline ?? AbortSignal.timeout)(total);
    const sent = assistantTurnRequestSchema.parse(request.body);
    bindStepDelivery(request, { durable: options.durable, scope: { id: sent.investigationId, sourceId: sent.sourceId }, confirm: () => confirmSource(request, sent.sourceId) });
    await noteTurnDecision(sent.sourceId);
    await sourceReadable(sent.sourceId);
    await investigationReadable(sent.investigationId, sent.sourceId);
    const body = withShownKeys(sent, request.hiddenTypes?.(sent.sourceId));
    // read before anything of the source is: what this turn is asked to use, or seals for later, is compared with it
    const usesWaiting = 'choice' in body || 'confirmation' in body || 'continue' in body;
    const access = await (usesWaiting ? itemAccessOf : issuedAccessOf)(request, body.sourceId);
    const typeDescriptions = describe?.(body.sourceId);
    if ('choice' in body) {
      await noteTurnStarted({ sourceId: body.sourceId, investigationId: body.investigationId, ...(body.turnId === undefined ? {} : { turnId: body.turnId }), ...hashOf(request, ['assistant-choice', 1, body.choice.intent]), maskOn: body.mask === true });
      return choiceTurn(request, access, body, readElements, AbortSignal.any([request.signal, deadline]), deadline);
    }
    if ('confirmation' in body) {
      await noteTurnStarted({ sourceId: body.sourceId, investigationId: body.investigationId, ...(body.turnId === undefined ? {} : { turnId: body.turnId }), ...hashOf(request, ['assistant-confirmation', 1, body.message]), question: body.message, maskOn: body.mask === true });
      return confirmationTurn(request, access, body, AbortSignal.any([request.signal, deadline]));
    }
    if ('continue' in body) {
      await noteTurnStarted({ sourceId: body.sourceId, investigationId: body.investigationId, ...(body.turnId === undefined ? {} : { turnId: body.turnId }), ...hashOf(request, ['assistant-continue', 1, body.continue.intent]), maskOn: body.mask === true });
      return continueTurn(request, access, body, body.continue);
    }
    const { message } = body;
    const words = countWords(message);
    if (words === 0) throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: 'empty-message' });
    await noteTurnStarted({ sourceId: body.sourceId, investigationId: body.investigationId, ...(body.turnId === undefined ? {} : { turnId: body.turnId }), ...hashOf(request, ['assistant-question', 1, message]), question: message, maskOn: body.mask === true });
    await dropWaiting(request, body);
    const limit = options.maxMessageWords();
    if (limit === undefined) throw unsupported();
    if (words > limit) return { status: 'too-long', words, limit };
    // the keys are the client's: they are read back into references before any model sees the message. Their form is judged as they were sent, so that it never differs with what is hidden
    const sentKeys = 'viewElementKeys' in sent ? (sent.viewElementKeys ?? []) : [];
    if (options.viewAnswer?.() !== undefined && !readViewKeys(sentKeys, body.sourceId).ok) throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: 'view-keys' });
    let summary: SummaryAttachment | undefined;
    if (body.summaryToken !== undefined) {
      // opened before anything is read or sent: a token that does not open ends the turn here, whatever the cause
      const policyVersion = await sourceVersionNow(request, body.sourceId);
      summary = policyVersion === undefined ? undefined : openAttachment(request.summaryOff === true ? undefined : options.summaryKeys?.(), body.summaryToken, { sourceId: body.sourceId, investigationId: body.investigationId, actorId: request.principalId, policyVersion, now: (options.now ?? Date.now)() });
      if (summary === undefined) return summaryInvalid();
    }
    const listing = patterns === undefined ? undefined : await patterns(body.sourceId);
    const built = listing === undefined ? undefined : buildPatternCatalog(listing);
    const viewRead = readViewKeys(body.viewElementKeys, body.sourceId);
    let context: TurnContext | undefined;
    let named: ElementRefs = { entities: [], edges: [], aggregates: [], derived: [] };
    try {
      holdMessage(request, body.message);
      stepsOf(request).routing();
      const signal = AbortSignal.any([request.signal, deadline]);
      context = await contextOf(body, readElements, signal);
      const scope = { investigationId: body.investigationId, sourceId: body.sourceId, mask: body.mask === true, signal };
      if (viewRead.ok) named = await readBackView(request, body.sourceId, viewRead.refs, readElements === undefined ? undefined : (refs) => readElements(scope, refs));
    } catch (error) {
      if (request.signal.aborted) throw new Error('the request was cancelled');
      const unavailable = unavailableOf(error) ?? timedOut(deadline, error);
      if (unavailable === undefined) throw error;
      return unavailable;
    }
    // the elements in view get keys of the same table as the thread's context, so that "this account" can be named; a key resolves only to a reference of the view or the thread
    // the elements the analyst has selected on the canvas that are in the view: a hint, marked on their lines for the router
    // the keys as sent serve validation and the binding of a confirmation; what the turn goes on with is what the read gave back
    const viewKeys = keysReadBack(request, body.sourceId, body.viewElementKeys, named);
    const selectedKeys = viewRead.ok ? selectedKeysOf(viewKeys, 'selectionKeys' in body ? body.selectionKeys : undefined) : [];
    const selectedRead = selectedKeys.length === 0 ? undefined : readViewKeys(selectedKeys, body.sourceId);
    noteTurn({ selectedElements: selectedKeys.length });
    // the entity the investigation was opened on, from its record: a hint for the router's view, never a gate, so a read that fails leaves the view as it was
    let anchor: Awaited<ReturnType<NonNullable<typeof investigationAnchor>>>;
    try {
      anchor = await investigationAnchor?.(body.investigationId, body.sourceId);
    } catch (error) {
      rethrowRulesFailure(error);
      if (request.signal.aborted) throw new Error('the request was cancelled');
      options.logger()?.warn({ event: 'assistant.anchor_unavailable' }, 'the entity the investigation started from could not be read, so the view carries no anchor');
      anchor = undefined;
    }
    const routed = withView(context, named, body.sourceId, selectedRead?.ok === true ? selectedRead.refs : undefined, anchor);
    holdElements(request, [...routed.keys.values()]);
    let outcome: RouterOutcome;
    try {
      outcome = await router({ sourceId: body.sourceId, investigationId: body.investigationId, message, viewElementKeys: viewKeys, confirmPerson: request.confirmPerson, ...(routed.viewText === undefined ? {} : { viewText: routed.viewText }), actorId: request.principalId, actorRole: request.principalRole, traceId: request.traceId, hidden: request.hiddenTypes?.(body.sourceId), ...(context === undefined && summary === undefined ? {} : { context: [context?.text, summary === undefined ? undefined : ATTACHED_SUMMARY_LINE].filter((part) => part !== undefined).join('\n\n') }), accepts: (reply) => reply.route !== 'clarify' || candidatesOfReply(reply, routed, options.folder(), body.sourceId) !== undefined, ...(built === undefined ? {} : { patternCatalog: built.catalog.text }) }, AbortSignal.any([request.signal, deadline]));
    } catch (error) {
      // the model returned a prompt other than the one sent, so nothing of the call is kept
      if (isAuditUnavailableError(error)) throw refuseUnrecorded(error);
      throw error;
    }
    switch (outcome.status) {
      case 'too-large':
        return { status: 'too-large', sentence: ASSISTANT_TOO_LARGE_SENTENCE };
      case 'failed':
        return { status: 'unavailable', kind: kindOf(outcome.code), readStarted: false };
      case 'unplaced':
        return (await agentAnswer(request, access, body, { viewKeys, route: 'view', callsUsed: outcome.calls, startedAt, deadline, context, patterns: built === undefined || listing === undefined ? undefined : { built, listing } })) ?? refused('unplaced');
      case 'routed': {
        const { reply } = outcome;
        if (reply.route === 'refuse' && reply.cause === 'unplaced') {
          // a message the router could not place goes to the agent, as one the router never answered does; only the agent's own end is the refusal
          return (await agentAnswer(request, access, body, { viewKeys, route: 'view', callsUsed: outcome.calls, startedAt, deadline, context, patterns: built === undefined || listing === undefined ? undefined : { built, listing } })) ?? refused('unplaced');
        }
        if (reply.route === 'refuse') return reply.cause === 'verdict' ? verdictRefusal({ overview: options.overview?.(), request, body: { ...body, viewElementKeys: viewKeys }, readElements, deadline, startedAt, callsUsed: outcome.calls }) : refused(reply.cause);
        if (reply.route === 'meaning') {
          // the names are matched by the server, which writes the answer; a name that matches no type is a question for the view
          // the same roles may ask as for the view route, whichever way the question is routed
          if (request.principalRole !== 'administrator' && request.principalRole !== 'investigator') throw new ExtensionRefusal({ code: 'ACCESS_DENIED' });
          const meant = meaningAnswerOf(reply.types, request.typeDescriptions?.(body.sourceId));
          if (meant !== undefined) {
            noteTurn({ route: 'view' });
            return meant;
          }
        }
        if (reply.route === 'clarify') {
          const found = candidatesOfReply(reply, routed, options.folder(), body.sourceId);
          const intent = options.folder()?.intent(body.sourceId, reply.intent);
          const kept = found === undefined || intent === undefined ? undefined : choiceValues(request, body.sourceId, intent, reply.role, othersOfClarify(reply, routed));
          if (kept !== undefined) {
            const unfit = await writtenValuesRefusal(request, body, reply.intent, reply.entities, AbortSignal.any([request.signal, deadline]), deadline);
            if (unfit !== undefined) return unfit;
          }
          let candidates: readonly Candidate[] | undefined;
          try {
            candidates = found === undefined || kept === undefined ? undefined : await titledFromView(found, routed, body, request, readElements, AbortSignal.any([request.signal, deadline]));
          } catch (error) {
            if (isAuditUnavailableError(error)) throw refuseUnrecorded(error);
            if (request.signal.aborted) throw new Error('the request was cancelled');
            const unavailable = unavailableOf(error) ?? timedOut(deadline, error);
            if (unavailable === undefined) throw error;
            return unavailable;
          }
          return kept === undefined || candidates === undefined || candidates.length === 0
            ? refused('unplaced')
            : clarificationAnswer(candidates, choicesOf(request, access, body, reply.intent, reply.role, kept, Object.keys(reply.elements ?? {}).filter((held) => held in kept)));
        }
        if (reply.route === 'view' || reply.route === 'meaning') {
          noteTurn({ route: 'view' });
          // the names the router said the message also asks the meaning of: the answer gets the fixed sentence for those without a description
          const askedTypes = reply.types;
          // the form the router chose for the answer: a table only when its reply says so, never read from the message
          const form = reply.route === 'view' ? reply.form : undefined;
          // the entity types of the elements the router context lists: they are in play for a follow-up, so that their descriptions reach the call
          const contextTypes = context === undefined ? undefined : [...new Set([...context.keys.values()].map((ref) => ref.entityType))];
          const answerView = options.viewAnswer?.();
          if (readElements === undefined || (answerView === undefined && options.agentTurn?.() === undefined)) return { status: 'not-answered', route: 'view', sentence: ASSISTANT_NOT_ANSWERED_SENTENCE };
          if (request.principalRole !== 'administrator' && request.principalRole !== 'investigator') throw new ExtensionRefusal({ code: 'ACCESS_DENIED' });
          // an attached summary is read beside the view by the view answer, which holds the rules for it; the agent is not given it
          const agented = summary !== undefined ? undefined : await agentAnswer(request, access, body, { viewKeys, route: 'view', callsUsed: outcome.calls, startedAt, deadline, context, patterns: built === undefined || listing === undefined ? undefined : { built, listing }, ...(form === undefined ? {} : { form }), ...(askedTypes === undefined ? {} : { askedTypes }) });
          if (agented !== undefined) return agented;
          if (answerView === undefined) return { status: 'not-answered', route: 'view', sentence: ASSISTANT_NOT_ANSWERED_SENTENCE };
          const progress: ViewProgress = { calls: 0, read: 0, readStarted: false };
          try {
            const capabilities = capabilitiesOf(request);
            const scope = { request, capabilities, options: runOptions, action: ASK_ACTION, sourceId: body.sourceId, mask: body.mask === true, investigationId: body.investigationId, viewElementKeys: viewKeys, ...(form === undefined ? {} : { form }), ...(askedTypes === undefined ? {} : { askedTypes }), ...(contextTypes === undefined ? {} : { contextTypes }), ...(built === undefined || listing === undefined ? {} : { patterns: { built, listing } }) };
            stepsOf(request).readingView();
            // the view answer is given the earlier turns' lines and the attached summary, so what both name is kept with its answer
            noteGiven(request, [...(context?.keys.values() ?? []), ...(summary?.given ?? [])]);
            const viewed = await answerView({ onAnswering: () => stepsOf(request).answering(), sourceId: body.sourceId, investigationId: body.investigationId, mask: body.mask === true, message, viewElementKeys: viewKeys, confirmPerson: request.confirmPerson, actorId: request.principalId, actorRole: request.principalRole, traceId: request.traceId, readElements, signal: request.signal, deadline, callsUsed: outcome.calls, startedAt, progress, ...(summary === undefined ? {} : { summary }), ...(selectedKeys.length === 0 ? {} : { selection: selectedKeys }), ...(context === undefined ? {} : { context: context.text }), ...(typeDescriptions === undefined ? {} : { typeDescriptions }), hiddenNames: request.hiddenTypes?.(body.sourceId)?.names, ...(askedTypes === undefined ? {} : { askedTypes }), ...(form === undefined ? {} : { form }), ...(contextTypes === undefined ? {} : { contextTypes }) });
            if (viewed.summary !== undefined) noteTurn({ summary: viewed.summary });
            return viewTurn(viewed);
          } catch (error) {
            if (isAuditUnavailableError(error)) throw refuseUnrecorded(error);
            // the gate's own refusal of the read, with no partial answer; every other refusal goes on as the gate gave it
            const unavailable = unavailableOf(error);
            if (unavailable === undefined) throw error;
            return unavailable;
          }
        }
        const capabilities = capabilitiesOf(request);
        if (options.folder()?.source(body.sourceId) === undefined) {
          await bookkeepEvent(runOptions, request, ASK_ACTION, body.sourceId, { kind: 'template', outcome: 'refused', cause: 'no-ask-for-source' });
          return answeredAsk(refusal('no-ask-for-source'));
        }
        const intentOfReply = options.folder()?.intent(body.sourceId, reply.intent);
        const resolved = entitiesOfReply(reply, routed, (role) => (intentOfReply === undefined ? undefined : roleEntityType(intentOfReply, role)));
        if (resolved.unheld !== undefined) {
          // no choice is offered with a value the person does not hold, and such a value is not looked up
          const [role] = resolved.unheld;
          const kept = intentOfReply === undefined || role === undefined ? undefined : choiceValues(request, body.sourceId, intentOfReply, role, resolved.entities);
          if (kept === undefined) return refused('unplaced');
          // a clarification is offered only for values that fit: the written ones are looked up first (a run that goes on is looked up where it is bound)
          const unfit = await writtenValuesRefusal(request, body, reply.intent, reply.entities, AbortSignal.any([request.signal, deadline]), deadline);
          if (unfit !== undefined) return unfit;
          try {
            return await clarifyUnheld(request, access, reply, resolved.unheld, kept, routed, { ...body, viewElementKeys: viewKeys }, readElements, AbortSignal.any([request.signal, deadline]));
          } catch (error) {
            if (request.signal.aborted) throw new Error('the request was cancelled');
            const unavailable = unavailableOf(error) ?? timedOut(deadline, error);
            if (unavailable === undefined) throw error;
            return unavailable;
          }
        }
        const agentedAsk = await agentAnswer(request, access, body, { viewKeys, route: 'ask', callsUsed: outcome.calls, startedAt, deadline, context, patterns: built === undefined || listing === undefined ? undefined : { built, listing } });
        if (agentedAsk !== undefined) return agentedAsk;
        const execution: Execution = { request, capabilities, options: runOptions, sourceId: body.sourceId, mask: body.mask === true, intent: reply.intent, entities: resolved.entities, keyedRoles: Object.keys(reply.elements ?? {}), continuing: false, action: ASK_ACTION, investigationId: body.investigationId, access, ...(built === undefined || listing === undefined ? {} : { patterns: { built, listing } }) };
        return runAndAnswer(execution, followUpsFor(request, access, body));
      }
      default: {
        const unreachable: never = outcome;
        return unreachable;
      }
    }
  }
}
