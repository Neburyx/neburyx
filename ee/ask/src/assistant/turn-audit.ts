import { AsyncLocalStorage } from 'node:async_hooks';
import {
  ExtensionRefusal,
  assistantTurnAuditDetailSchema,
  isTokenCount,
  listsOfBlocks,
  sourceVersionNow,
  tablesOfBlocks,
  tokenCount,
  type AssistantThreadResponse,
  type AssistantTurnAnswer,
  type AssistantTurnAuditDetail,
  type AssistantThreadTurnWrite,
  type AuditEvent,
  type AuditResult,
  type AuditSink,
  type ExtensionLogger,
  type ExtensionRequest,
  isAccessChanged,
  rulesFailureOf,
  type ElementRef,
} from '@neburyx/contracts';
import { gateClientOf, type ModelAnswer } from '@neburyx/ee-ai-runtime';
import { gateCodeOf } from '@neburyx/ee-assistant-agent';
import { refusalFactsOf, refusalRowOf, type RefusalFacts, type RefusalRecorder } from '../audit-refusal.js';
import { bookkeepingAnswerOf } from './turn-classification.js';
import { createTurnRun, type CallRecord, type TurnRun, type TurnRunDeps } from './turn-run.js';
import { ACCESS_UNCHECKED_CAUSE, type AssistantContextTurn } from './thread-store.js';
import { bindingsApproved, storedAnswerOf } from './thread-answer.js';
import { classifyItem, type ClassifyContext, type Provenance } from './sensitive-items.js';
import { openTurnThread, type TurnThread, type TurnThreadDeps, type WrittenFrom } from './turn-thread.js';
import { givenOf, noteGiven, noteGivenUnknown } from './told.js';
import { holdsModelText } from './server-sentences.js';

export const TURN_CLOSED_ACTION = 'assistant.turn.closed';
const TURN_EVENT_NOT_BUILT = 'assistant-turn-event-not-built';

type Route = NonNullable<AssistantTurnAuditDetail['route']>;
type Usage = { readonly kind: 'known'; readonly inputTokens: number; readonly outputTokens: number } | { readonly kind: 'unknown' };

/** What a turn knows as it runs: ids, codes, hashes and counts, never a message, a reply or a value. */
interface TurnNotes {
  readonly request: ExtensionRequest;
  /** The decision on the turn's source as it was first read, and the last check against it. */
  access?: { readonly sourceId: string; readonly version: string | undefined; checked: Promise<void>; differs?: true };
  /** Opens the turn's run when the turn passes its first checks. */
  readonly open: (started: { readonly sourceId: string; readonly investigationId: string; readonly threadEpoch?: number; readonly guardLost?: () => void }) => TurnRun;
  readonly openThread: (started: { readonly sourceId: string; readonly investigationId: string; readonly turnId?: string; readonly policyVersion?: string }) => Promise<TurnThread | undefined>;
  /** The operator's logger, for the lines a turn writes while it runs. */
  readonly logger: () => ExtensionLogger | undefined;
  /** Whether the line of a check that could not run was written: one line a turn, however many checks were refused. */
  checkRefusedNoted?: boolean;
  /** What the first refused model call of the turn says of itself: its event's ID and its counts. */
  refusedCall?: RefusalFacts;
  /** The action of the first event of the turn that could not be stored while the turn went on; the turn records its refusal once, when it ends. */
  eventLost?: string;
  run?: TurnRun;
  thread?: TurnThread;
  questionHash?: string;
  /** The question as typed, for a turn that carries one, and whether the request asked for the mask: for the thread only. */
  question?: string;
  maskOn?: boolean;
  entities?: AssistantThreadTurnWrite['entities'];
  citedRefs?: AssistantThreadTurnWrite['citationRefs'];
  started?: { readonly sourceId: string; readonly investigationId: string };
  calls: number;
  /** The model calls an application tool made outside the turn's own recording (the AI case summary's), counted in the turn's calls and in no other field of it. */
  summaryCalls?: number;
  /** Whether any text a model call of the turn was given held the value of a property of an element. */
  propertyValuesSent?: boolean;
  modelRef?: string;
  promptId?: string;
  promptVersion?: string;
  instructionsSha256?: string;
  usage?: Usage;
  intent?: string;
  templateId?: NonNullable<AssistantTurnAuditDetail['templateId']>;
  paramsHash?: string;
  steps?: number;
  route?: Route;
  answered?: boolean;
  citedElements?: number;
  selectedElements?: number;
  cause?: string;
  summary?: { readonly kept: number; readonly dropped: number };
  tableRowsLeftOut?: number;
  listItemsDropped?: number;
  tableCitesAdded?: number;
  resultsStubbed?: number;
  /** That the reads being made are made again after a decision; and the record of the waiting turn this turn goes on from. */
  replaying?: boolean;
  resumes?: string;
  /** Why the last look before keeping did not succeed: the person's access has changed, or it could not be read. */
  unconfirmed?: Unconfirmed;
  /** The answer the handler made where that look could not be made: the thread keeps the turn without it. */
  unshown?: AssistantTurnAnswer;
  /** What the look threw where it was the one after the closing event: the answer is not released. */
  late?: { readonly error: unknown };
  /** How to put back what the turn changed of the person's waiting confirmations, newest last: made when the turn is not let through or fails for the type rules. */
  readonly undo: (() => Promise<void>)[];
}

type Unconfirmed = 'changed' | 'unread';

const unconfirmedBy = (error: unknown): Unconfirmed => (error instanceof ExtensionRefusal ? 'changed' : 'unread');

const scope = new AsyncLocalStorage<TurnNotes>();

const note = (change: (notes: TurnNotes) => void): void => {
  const notes = scope.getStore();
  if (notes !== undefined) change(notes);
};

/** Notes that an event of the running turn could not be stored; false outside a turn, where the caller records the refusal itself. */
export function noteEventLost(action: string): boolean {
  const notes = scope.getStore();
  if (notes === undefined) return false;
  notes.eventLost ??= action;
  return true;
}

/** What the answer of the turn's route tells the closing event beyond what the turn's answer carries: lane code that answers a turn calls this. `answered` is true for an answer of which the checks kept at least one sentence. */
export interface TurnNote {
  readonly route?: Route;
  readonly answered?: boolean;
  readonly citedElements?: number;
  /** How many elements the person selected that the turn kept; a count and nothing of them. */
  readonly selectedElements?: number;
  /** The things the accepted answer cited, which the thread keeps as references; their number is `citedElements` unless that is given. */
  readonly citedRefs?: AssistantThreadTurnWrite['citationRefs'];
  readonly cause?: string;
  /** How many sentences of an attached summary still held and how many did not. */
  readonly summary?: { readonly kept: number; readonly dropped: number };
  /** How many rows of tables the answer left out whole (no table of it is shown), counted as dropped rows in the closing event. */
  readonly tableRowsLeftOut?: number;
  /** How many items of lists the checks removed or the total of 12 cut: a count and nothing of them. */
  readonly listItemsDropped?: number;
  /** How many cites the server added to the rows of the tables shown, the ends of the relationships they cite: a count and nothing of them. */
  readonly tableCitesAdded?: number;
  /** How many read results a request of the turn replaced by a note that their lines are repeated below: a count and nothing of them. */
  readonly resultsStubbed?: number;
}

/** Notes what the route of a turn knows; outside a turn it does nothing. */
export function noteTurn(change: TurnNote): void {
  note((notes) => {
    if (change.route !== undefined) notes.route = change.route;
    if (change.answered !== undefined) notes.answered = change.answered;
    if (change.citedRefs !== undefined) {
      notes.citedRefs = change.citedRefs;
      notes.citedElements ??= change.citedRefs.length;
    }
    if (change.citedElements !== undefined) notes.citedElements = change.citedElements;
    if (change.selectedElements !== undefined) notes.selectedElements = change.selectedElements;
    if (change.cause !== undefined) notes.cause = change.cause;
    if (change.summary !== undefined) notes.summary = change.summary;
    if (change.tableRowsLeftOut !== undefined) notes.tableRowsLeftOut = change.tableRowsLeftOut;
    if (change.listItemsDropped !== undefined) notes.listItemsDropped = change.listItemsDropped;
    if (change.tableCitesAdded !== undefined) notes.tableCitesAdded = change.tableCitesAdded;
    if (change.resultsStubbed !== undefined) notes.resultsStubbed = change.resultsStubbed;
  });
}

/** What the classifier reads of the text an answer was written from: the values sent for every element, every element key, the type of each. Kept with the answer object itself, so that the answer a turn ends with is classified against the text it was checked against and never another attempt's. */
const PROVENANCE = new WeakMap<object, Provenance>();
/** The provenance of an answer carried to its copy, when a later step copies it (the follow-ups added to an answer): the copy is the answer the turn ends with. */
export const carryProvenance = <T extends AssistantTurnAnswer>(from: AssistantTurnAnswer, copy: T): T => {
  const held = PROVENANCE.get(from);
  if (held !== undefined) PROVENANCE.set(copy, held);
  return copy;
};
/** Notes what the text of an answer was written from, for an answer that goes into the turn's own answer in another shape. */
export const noteGivenOf = (request: ExtensionRequest, answer: AssistantTurnAnswer): void => {
  const held = PROVENANCE.get(answer);
  if (held === undefined) noteGivenUnknown(request);
  else noteGiven(request, held.given);
};
export const stampProvenance = <T extends AssistantTurnAnswer>(answer: T, provenance: Provenance): T => {
  PROVENANCE.set(answer, provenance);
  return answer;
};

/** Keeps the version of the person's decision on the turn's source, read before the turn's first check of it: every later check is against this one. */
export const noteTurnDecision = async (sourceId: string): Promise<void> => {
  const notes = scope.getStore();
  if (notes === undefined) return;
  notes.access = { sourceId, version: await sourceVersionNow(notes.request, sourceId), checked: Promise.resolve() };
};

/**
 * Looks at the person and reads the decision on the turn's source again: before a model call, before a streamed part that names a read, and before the answer is released or stored. A lost grant is refused as an unreadable source is, with its `denied` event,
 * and any other difference is `CONFLICT`, `read-access-changed`. A refusal is kept: every later check gives it again without asking, so it is recorded once. A caller that is not certain to be in a turn
 * names its request, and the person of it alone is looked at where there is no decision to read again; without one, outside a turn it does nothing.
 */
export function checkTurnAccess(request?: Pick<ExtensionRequest, 'confirmPerson'>): Promise<void> {
  const notes = scope.getStore();
  const access = notes?.access;
  if (notes === undefined || access === undefined) return request?.confirmPerson?.() ?? Promise.resolve();
  access.checked = access.checked.then(async () => {
    // the person first: one who can no longer act, or has lost the source, is answered as that before the versions are compared
    await notes.request.confirmPerson?.();
    const version = await sourceVersionNow(notes.request, access.sourceId);
    if (version === access.version) {
      // with no version then or now there is nothing to compare, so the source itself is asked for again
      if (version === undefined) await gateClientOf(notes.request).sourceReadable?.(access.sourceId);
      return;
    }
    access.differs = true;
    await gateClientOf(notes.request).sourceReadable?.(access.sourceId);
    throw new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' });
  });
  return access.checked;
}

/** Looks made once the answer exists and before it is returned: a person who cannot be read there is given no answer, and the turn still keeps its question. */
export async function lookAtMade(made: AssistantTurnAnswer, look: () => Promise<void>): Promise<void> {
  try {
    await look();
  } catch (error) {
    const notes = scope.getStore();
    if (notes !== undefined && unconfirmedBy(error) === 'unread') {
      notes.unconfirmed = 'unread';
      notes.unshown = made;
    }
    throw error;
  }
}

/** The turn passed the checks that come before it: from here on it ends in a closing event, and the investigation's epoch is read before the turn does any other work. `questionHash` is the keyed hash of the message, for the thread. */
export const noteTurnStarted = async (started: { readonly sourceId: string; readonly investigationId: string; readonly turnId?: string; readonly questionHash?: string; readonly question?: string; readonly maskOn?: boolean }): Promise<void> => {
  const notes = scope.getStore();
  if (notes === undefined) return;
  notes.started = { sourceId: started.sourceId, investigationId: started.investigationId };
  // the closing event is certain from here on
  notes.request.recordsItsEnding?.();
  notes.steps = 0;
  if (started.questionHash !== undefined) notes.questionHash = started.questionHash;
  if (started.question !== undefined) notes.question = started.question;
  notes.maskOn = started.maskOn === true;
  const version = notes.access?.version;
  notes.thread = await notes.openThread({ ...notes.started, ...(started.turnId === undefined ? {} : { turnId: started.turnId }), ...(version === undefined ? {} : { policyVersion: version }) });
  // the run is opened once the thread's count is known, so its record keeps the count its turn read and a late write of its text can be told from one that belongs to the thread as it is
  notes.run = notes.open({ ...notes.started, ...(notes.thread?.epoch === undefined ? {} : { threadEpoch: notes.thread.epoch }), guardLost: () => notes.thread?.suppress() });
};

/** The caller's last `limit` turns of the thread of the turn that is running; none outside a turn, before the turn started or when the thread cannot be read. */
export const readTurnContext = async (limit: number): Promise<readonly AssistantContextTurn[]> => (await scope.getStore()?.thread?.context(limit)) ?? [];

/** The caller's last `limit` turns of the thread of the turn that is running, as a read of the thread presents them; none outside a turn, before the turn started or when the thread cannot be read. */
export const readTurnText = async (limit: number, maskNow: boolean, sensitivityVersion: () => string | undefined, noted: WrittenFrom): Promise<AssistantThreadResponse | undefined> => scope.getStore()?.thread?.text(limit, maskNow, sensitivityVersion, noted);

/** The id of the run of the turn that is running, for the events it writes; absent outside a turn and before the turn started. */
export const currentRunId = (): string | undefined => scope.getStore()?.run?.id;

/** Notes the model calls of an AI case summary drafted in this turn: the closing event counts them in the turn's calls; its model, prompt and token fields hold only the calls the turn made through its own recording. */
export const noteSummaryCalls = (calls: number): void => note((notes) => void (notes.summaryCalls = (notes.summaryCalls ?? 0) + calls));

/** Notes that the text of a model call of this turn is about to be sent, and whether it holds the value of a property (`AssembledText.carriesPropertyValues`): the closing event says whether any did, and never what a value was. */
export const notePropertyValuesSent = (carries: boolean): void => note((notes) => void (notes.propertyValuesSent = notes.propertyValuesSent === true || carries));

/**
 * One warn line for a check of a reply that could not run: its cause, the turn and the route that made the check, and no word of the question or the answer. The line is the operator's; a logger that fails changes nothing.
 * Same shape and cause names as the case summary's `summary.check_refused`. The turn's id is left out when the turn has no thread. At most one line a turn: a second refused check of the same turn (two answers in one reply of the model, once the turn was stopped) writes none.
 */
export type CheckRefusedReason = 'worker-failed' | 'timeout' | 'cancelled';

export const noteCheckRefused = (reason: CheckRefusedReason, route: 'view' | 'tool'): void =>
  note((notes) => {
    if (notes.checkRefusedNoted === true) return;
    notes.checkRefusedNoted = true;
    try {
      notes.logger()?.warn({ event: 'assistant.check_refused', reason, route, ...(notes.thread === undefined ? {} : { turnId: notes.thread.turnId }) }, 'a check of an assistant reply could not run');
    } catch {
      // a logger that fails changes nothing
    }
  });

/** A model call of the turn could not be recorded: its event's ID and token counts are kept for the refusal and its counts join the turn's own, an unknown count staying unknown. Returns the refusal the turn ends with. */
export const refuseUnrecorded = (error: unknown): ExtensionRefusal => {
  note((notes) => {
    if (notes.refusedCall !== undefined) return;
    notes.refusedCall = refusalFactsOf(error);
    if (notes.refusedCall.usage?.kind === 'known') notes.usage = notes.refusedCall.usage;
  });
  return new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
};

/** Marks the reads that follow as made again to carry on a turn after the analyst's decision (their events say so), or no longer. */
export const noteReplaying = (replaying: boolean): void => note((notes) => void (notes.replaying = replaying));
export const isReplaying = (): boolean => scope.getStore()?.replaying === true;

/** Notes how to put back a change of the running turn, made only where the person could be confirmed; a turn that is refused for their access, or whose access cannot be checked, puts it back, and so does one that fails for the type rules, which is no decision about what it changed. */
export const noteUndo = (undo: () => Promise<void>): void => note((notes) => void notes.undo.push(undo));

/** Notes the record of the waiting turn this turn goes on from. */
export const noteResumes = (runId: string): void => note((notes) => void (notes.resumes = runId));

const NO_CALL_RECORD: CallRecord = { received: () => undefined, end: () => undefined };

/** What a model call of the turn is known by; the run id is absent outside a turn. */
export interface ModelCallNote {
  readonly runId?: string;
  /** For the context of the audited call: keeps what the provider returned the moment it returns. */
  readonly received: (answer: ModelAnswer) => void;
  readonly end: CallRecord['end'];
}

/** A model call is about to be made: its prompt and the configured model, which stay if the call throws or is aborted, and its record, written before the call and ended after it. */
export function startModelCall(call: { readonly modelRef: string; readonly promptId: string; readonly promptVersion: number; readonly instructionsSha256: string; readonly instructions: string; readonly values: string; readonly tools?: readonly string[] }): ModelCallNote {
  const notes = scope.getStore();
  if (notes === undefined) return { received: NO_CALL_RECORD.received, end: NO_CALL_RECORD.end };
  notes.calls += 1;
  notes.modelRef = call.modelRef;
  notes.promptId = call.promptId;
  notes.promptVersion = String(call.promptVersion);
  notes.instructionsSha256 = call.instructionsSha256;
  delete notes.usage;
  const record = notes.run?.startCall({ instructionsSha256: call.instructionsSha256, instructions: call.instructions, values: call.values, ...(call.tools === undefined ? {} : { tools: call.tools }) }) ?? NO_CALL_RECORD;
  return { ...(notes.run === undefined ? {} : { runId: notes.run.id }), received: record.received, end: record.end };
}

/** The provider's answer arrived: the model that answered, when it said so, and the usage. */
export const noteModelAnswer = (answer: { readonly model?: string; readonly usage?: Usage }): void =>
  note((notes) => {
    if (answer.model !== undefined) notes.modelRef = answer.model;
    notes.usage = answer.usage ?? { kind: 'unknown' };
  });

/** An intent is about to run: the first one of a turn gives the turn its intent, template and keyed hash of parameters; every one counts as a step. */
export const noteRun = (run: { readonly intent: string; readonly templateId?: TurnNotes['templateId']; readonly paramsHash: string }): void =>
  note((notes) => {
    if (notes.intent === undefined) {
      notes.intent = run.intent;
      if (run.templateId !== undefined) notes.templateId = run.templateId;
      notes.paramsHash = run.paramsHash;
    }
    notes.steps = (notes.steps ?? 0) + 1;
    notes.route ??= 'ask';
  });

/** The elements the parameters of a read resolved to, noted once the gate has run it: a read it refused used none of them, so the turn keeps none. */
export const noteElements = (entities: AssistantThreadTurnWrite['entities']): void =>
  note((notes) => {
    notes.entities = [...(notes.entities ?? []), ...entities];
  });

/** A step that is not an intent (the view read again) ran: it counts as a step of the turn. */
export const noteStep = (): void =>
  note((notes) => {
    notes.steps = (notes.steps ?? 0) + 1;
    notes.route ??= 'ask';
  });

const codeOf = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'unknown';

interface Ending {
  readonly route?: Route;
  readonly outcome: AssistantTurnAuditDetail['outcome'];
  readonly result: AuditResult;
  readonly cause?: string;
  readonly valueKind?: 'other-type' | 'not-found' | 'hidden';
  readonly failureKind?: string;
  readonly intent?: string;
  readonly citedElements?: number;
  readonly table?: { readonly shown: number; readonly dropped?: number; readonly notShown?: number };
  readonly list?: { readonly shown: number; readonly dropped?: number };
}

const tableOf = (tables: readonly { readonly rows: readonly unknown[]; readonly droppedRows?: number; readonly moreNotShown?: number }[], leftOut: number): NonNullable<Ending['table']> => {
  const dropped = tables.reduce((sum, table) => sum + (table.droppedRows ?? 0), leftOut);
  const notShown = tables.reduce((sum, table) => sum + (table.moreNotShown ?? 0), 0);
  return { shown: tables.reduce((sum, table) => sum + table.rows.length, 0), ...(dropped === 0 ? {} : { dropped }), ...(notShown === 0 ? {} : { notShown }) };
};

function endingOf(notes: TurnNotes, answer: AssistantTurnAnswer): Ending {
  switch (answer.status) {
    case 'answered':
      if (answer.route === 'refuse') return { route: 'refuse', outcome: 'refused', result: 'refused', cause: answer.cause, ...(answer.overview === undefined ? {} : { citedElements: answer.overview.citations.length }) };
      if ('blocks' in answer) {
        const tables = tablesOfBlocks(answer.blocks);
        const lists = listsOfBlocks(answer.blocks);
        const listDropped = notes.listItemsDropped ?? 0;
        return { route: answer.route, outcome: 'answered', result: 'success', citedElements: answer.citations.length, ...(tables.length === 0 && (notes.tableRowsLeftOut ?? 0) === 0 ? {} : { table: tableOf(tables, notes.tableRowsLeftOut ?? 0) }), ...(lists.length === 0 && listDropped === 0 ? {} : { list: { shown: lists.reduce((sum, list) => sum + list.items.length, 0), ...(listDropped === 0 ? {} : { dropped: listDropped }) } }), ...('stoppedAt' in answer && answer.stoppedAt !== undefined ? { cause: `limit-${answer.stoppedAt}` } : {}) };
      }
      if ('refused' in answer.answer) return { route: 'ask', outcome: 'refused', result: 'refused', cause: answer.answer.refused.cause, ...(answer.answer.refused.valueNotFit === undefined ? {} : { valueKind: answer.answer.refused.valueNotFit.kind }), ...(answer.answer.refused.intent === undefined ? {} : { intent: answer.answer.refused.intent }) };
      return {
        route: 'ask',
        outcome: 'answered',
        result: answer.answer.answered.outcome === 'partial' || answer.answer.answered.continueToken !== undefined ? 'partial' : 'success',
        intent: answer.answer.answered.intent,
        ...(answer.answer.answered.summary === undefined ? {} : { citedElements: answer.answer.answered.summary.citations.length }),
        ...(answer.stoppedAt === undefined ? {} : { cause: `limit-${answer.stoppedAt}` }),
      };
    case 'not-answered':
      if (notes.answered === true) return { route: answer.route, outcome: 'answered', result: 'success', ...(notes.citedElements === undefined ? {} : { citedElements: notes.citedElements }) };
      return { route: answer.route, outcome: 'refused', result: 'refused', cause: notes.cause ?? 'not-answered' };
    case 'meaning':
      return { route: 'view', outcome: 'answered', result: 'success', cause: 'meaning' };
    case 'no-description':
      return { route: answer.route, outcome: 'answered', result: 'success', cause: 'no-description' };
    case 'unavailable':
      return { ...(notes.route === 'view' ? { route: 'view' as const } : answer.readStarted ? { route: 'ask' as const } : {}), outcome: 'failed', result: 'failed', failureKind: answer.kind };
    case 'too-large':
      return { outcome: 'refused', result: 'refused', cause: 'too-large' };
    case 'limit':
      return { outcome: 'refused', result: 'refused', cause: `limit-${answer.limit}` };
    case 'too-long':
      return { outcome: 'refused', result: 'refused', cause: 'too-long' };
    case 'continue-invalid':
      return { outcome: 'refused', result: 'refused', cause: 'continue-invalid' };
    case 'clarification':
      return { route: 'ask', outcome: 'clarification', result: 'success' };
    case 'choice-invalid':
      return { outcome: 'refused', result: 'refused', cause: 'choice-invalid' };
    case 'summary-invalid':
      return { outcome: 'refused', result: 'refused', cause: 'summary-invalid' };
    case 'confirmation-invalid':
      return { outcome: 'refused', result: 'refused', cause: 'confirmation-invalid' };
    case 'cancelled':
      return { outcome: 'cancelled', result: 'failed', failureKind: 'cancelled' };
    case 'confirmation':
      return { route: 'ask', outcome: 'confirmation', result: 'success' };
    default: {
      const unreachable: never = answer;
      return unreachable;
    }
  }
}

/** The application's own codes a turn's event names. Whatever else an error holds as its code is not passed on. */
const APPLICATION_CODES = ['SOURCE_UNAVAILABLE', 'NOT_FOUND'];

/** The code of what ended a turn: of a refusal of the extension, or one of the application's own codes above. */
const failureCodeOf = (error: unknown): string | undefined => {
  if (error instanceof ExtensionRefusal) return error.code;
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  return APPLICATION_CODES.find((known) => known === code);
};

const endingOfError = (error: unknown): Ending =>
  isAccessChanged(error)
    ? { outcome: 'refused', result: 'refused', cause: 'read-access-changed' }
    : { outcome: 'failed', result: 'failed', failureKind: codeOf(failureCodeOf(error) ?? 'internal') };

function detailOf(notes: TurnNotes, ending: Ending): AssistantTurnAuditDetail {
  const route = ending.route ?? notes.route;
  const intent = ending.intent ?? notes.intent;
  const known = notes.usage?.kind === 'known' ? notes.usage : undefined;
  const count = (value: number | undefined): 'unknown' | ReturnType<typeof tokenCount> => (value !== undefined && isTokenCount(value) ? tokenCount(value) : 'unknown');
  const call =
    notes.calls === 0
      ? {}
      : {
          ...(notes.modelRef === undefined ? {} : { modelRef: notes.modelRef }),
          ...(notes.promptId === undefined ? {} : { promptId: notes.promptId }),
          ...(notes.promptVersion === undefined ? {} : { promptVersion: notes.promptVersion }),
          ...(notes.instructionsSha256 === undefined ? {} : { instructionsSha256: notes.instructionsSha256 }),
          tokensIn: count(known?.inputTokens),
          tokensOut: count(known?.outputTokens),
        };
  return assistantTurnAuditDetailSchema.parse({
    ...(route === undefined ? {} : { route }),
    outcome: ending.outcome,
    ...(ending.cause === undefined ? {} : { cause: ending.cause }),
    ...(ending.valueKind === undefined ? {} : { valueKind: ending.valueKind }),
    ...(ending.failureKind === undefined ? {} : { failureKind: ending.failureKind }),
    ...(intent === undefined ? {} : { intent }),
    ...(notes.templateId === undefined ? {} : { templateId: notes.templateId }),
    ...(notes.paramsHash === undefined ? {} : { paramsHash: notes.paramsHash }),
    ...(notes.steps === undefined ? {} : { steps: notes.steps }),
    ...(ending.citedElements === undefined ? {} : { citedElements: ending.citedElements }),
    ...(ending.list === undefined ? {} : { listItemsShown: ending.list.shown, ...(ending.list.dropped === undefined ? {} : { listItemsDropped: ending.list.dropped }) }),
    ...(ending.table === undefined ? {} : { form: 'table' as const, tableRowsShown: ending.table.shown, ...(ending.table.dropped === undefined ? {} : { tableRowsDropped: ending.table.dropped }), ...(ending.table.notShown === undefined ? {} : { tableRowsNotShown: ending.table.notShown }), ...((notes.tableCitesAdded ?? 0) === 0 ? {} : { tableCitesAdded: notes.tableCitesAdded }) }),
    ...(notes.selectedElements === undefined || notes.selectedElements === 0 ? {} : { selectedElements: notes.selectedElements }),
    ...(notes.resultsStubbed === undefined ? {} : { resultsStubbed: notes.resultsStubbed }),
    ...(notes.summary === undefined ? {} : { summarySentencesKept: notes.summary.kept, summarySentencesDropped: notes.summary.dropped }),
    modelCalls: notes.calls + (notes.summaryCalls ?? 0),
    ...(notes.calls + (notes.summaryCalls ?? 0) > 0 ? { propertyValuesSent: notes.propertyValuesSent === true } : {}),
    ...(notes.run === undefined ? {} : { runId: notes.run.id }),
    ...(notes.resumes === undefined ? {} : { resumes: notes.resumes }),
    ...call,
  });
}

function closingEvent(request: ExtensionRequest, started: NonNullable<TurnNotes['started']>, result: AuditResult, turn: AssistantTurnAuditDetail): AuditEvent {
  return { actorId: request.principalId, actorRole: request.principalRole, action: TURN_CLOSED_ACTION, result, sourceId: started.sourceId, investigationId: started.investigationId, traceId: request.traceId, detail: { turn } };
}

function endingFor(request: ExtensionRequest, notes: TurnNotes, outcome: { readonly answer: AssistantTurnAnswer } | { readonly error: unknown }): Ending {
  // a delivery refused for the person's access stops the turn too, and that is not the client giving up
  if (request.signal.reason instanceof ExtensionRefusal) return endingOfError(request.signal.reason);
  const ending: Ending = 'answer' in outcome ? endingOf(notes, outcome.answer) : endingOfError(outcome.error);
  return request.signal.aborted ? { ...ending, outcome: 'cancelled', result: 'failed', failureKind: 'cancelled' } : ending;
}

/** The things an accepted answer cited, as references: the element or relationship of each citation of an answer from the view, or of the summary of an Ask answer. */
function citationRefsOf(notes: TurnNotes, outcome: { readonly answer: AssistantTurnAnswer } | { readonly error: unknown }): AssistantThreadTurnWrite['citationRefs'] {
  if (notes.citedRefs !== undefined) return notes.citedRefs;
  if ('answer' in outcome && outcome.answer.status === 'answered' && 'blocks' in outcome.answer) return outcome.answer.citations.flatMap((citation) => (citation.kind === 'description' || citation.kind === 'read' ? [] : [citation.ref]));
  if (!('answer' in outcome) || outcome.answer.status !== 'answered' || outcome.answer.route !== 'ask' || !('answer' in outcome.answer) || !('answered' in outcome.answer.answer)) return [];
  return outcome.answer.answer.answered.summary?.citations.map((citation) => citation.element) ?? [];
}

/** The element a refusal names by its title: the sentence was written from it, though no model was given it. */
function namedByRefusal(answer: AssistantTurnAnswer): readonly ElementRef[] {
  if (answer.status !== 'answered' || answer.route !== 'ask' || !('answer' in answer) || !('refused' in answer.answer)) return [];
  const citation = answer.answer.refused.valueNotFit?.citation;
  return citation === undefined ? [] : [citation.ref];
}

/** The text a turn keeps in its thread: the question as typed and the answer in its stored form, for an answered or refused turn only; a waiting turn keeps none, and a turn whose answer has no stored form yet keeps its question alone. */
function textOf(request: ExtensionRequest, notes: TurnNotes, kept: 'answered' | 'refused' | 'waiting', outcome: { readonly answer: AssistantTurnAnswer } | { readonly error: unknown }): Partial<Pick<AssistantThreadTurnWrite, 'question' | 'maskOn' | 'answer' | 'sensitivityVersion'>> | undefined {
  if (kept === 'waiting') return {};
  const maskOn = notes.maskOn === true;
  const sourceId = notes.started?.sourceId;
  // the keys and the version are read from the live mapping one after the other: when the version moved between the reads, the pair is not one snapshot, and neither is used
  const before = sourceId === undefined ? undefined : safely(() => request.sensitivityVersion?.(sourceId));
  const read = sourceId === undefined ? undefined : safely(() => request.sensitiveKeys?.(sourceId));
  const after = sourceId === undefined ? undefined : safely(() => request.sensitivityVersion?.(sourceId));
  const steady = before !== undefined && before === after;
  const keys = steady ? read : undefined;
  const version = steady ? before : undefined;
  const provenance = 'answer' in outcome ? PROVENANCE.get(outcome.answer) : undefined;
  const context: ClassifyContext = { sentValues: provenance?.sentValues, sent: provenance?.sent ?? [], typeOf: provenance?.typeOf ?? (() => undefined), sensitiveKeys: keys };
  const stored = 'answer' in outcome ? storedAnswerOf(outcome.answer, maskOn, (text, cited) => classifyItem(text, cited, context)) : undefined;
  // a model's answer whose own text cannot be told from what it was written from keeps no list
  const unnamed = provenance === undefined && 'answer' in outcome && 'blocks' in outcome.answer && stored?.answer !== undefined && holdsModelText(stored.answer);
  const refused = 'answer' in outcome ? namedByRefusal(outcome.answer) : [];
  const given = unnamed ? undefined : givenOf(request, [...(provenance?.given ?? []), ...refused]);
  const answer = stored?.answer === undefined || given === undefined ? stored?.answer : { ...stored.answer, given };
  // a binding to anything the classifier could not have approved refuses the write as a whole: nothing of the turn is stored
  if (stored !== undefined && !maskOn && !bindingsApproved(stored.answer, context, stored.keyOf, sourceId)) return undefined;
  return { ...(notes.question === undefined ? {} : { question: notes.question }), maskOn, ...(answer === undefined ? {} : { answer }), ...(version === undefined ? {} : { sensitivityVersion: version }) };
}

/** Runs a capability of the request: one that throws is as if it were absent. */
function safely<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** A turn that ended answered or refused on a route is kept in the thread as references and metadata; a turn that failed, was cancelled or was not let through leaves nothing. */
function storeThread(request: ExtensionRequest, notes: TurnNotes, ending: Ending, outcome: { readonly answer: AssistantTurnAnswer } | { readonly error: unknown }): void {
  const route = ending.route ?? notes.route;
  const kept = ending.outcome === 'confirmation' ? ('waiting' as const) : ending.outcome === 'answered' || ending.outcome === 'refused' ? ending.outcome : undefined;
  if (notes.thread === undefined || route === undefined || kept === undefined) return;
  // a summary that could not be used, or a turn refused because the access changed, leaves nothing in the thread, even when the turn had been placed on a route
  if (ending.cause === 'summary-invalid' || ending.cause === 'read-access-changed') return;
  const text = textOf(request, notes, kept, outcome);
  // nothing that was read is named for a turn whose access could not be checked
  const unread = ending.cause === ACCESS_UNCHECKED_CAUSE;
  if (text === undefined) {
    notes.thread.refused('binding');
    return;
  }
  const known = notes.usage?.kind === 'known' ? notes.usage : undefined;
  const intent = ending.intent ?? notes.intent;
  notes.thread.write({
    route,
    outcome: kept,
    ...(ending.cause === undefined ? {} : { cause: ending.cause }),
    questionHash: notes.questionHash ?? '',
    ...(intent === undefined ? {} : { intent }),
    ...(notes.templateId === undefined ? {} : { templateId: notes.templateId }),
    entities: unread ? [] : (notes.entities ?? []),
    citationRefs: unread ? [] : citationRefsOf(notes, outcome),
    steps: notes.steps ?? 0,
    ...(notes.calls === 0 || notes.modelRef === undefined ? {} : { modelRef: notes.modelRef }),
    ...(notes.calls === 0 || notes.promptVersion === undefined ? {} : { promptVersion: notes.promptVersion }),
    ...(known === undefined || notes.calls === 0 ? {} : { tokensIn: known.inputTokens, tokensOut: known.outputTokens }),
    ...(notes.run === undefined ? {} : { runId: notes.run.id }),
    ...text,
  }, unread ? undefined : async () => void (await request.confirmBeforeKeeping?.()));
}

/** A turn that had its answer when the person could not be read keeps its question and says the answer was not checked. */
function storeUnchecked(request: ExtensionRequest, notes: TurnNotes, made: AssistantTurnAnswer, error: unknown): void {
  const ending = endingOf(notes, made);
  if (ending.cause === 'summary-invalid' || (ending.outcome !== 'answered' && ending.outcome !== 'refused')) return;
  // a client that gave up leaves nothing; a look before a part of a stream stops the turn with its own failure
  if (request.signal.aborted && request.signal.reason !== error) return;
  storeThread(request, notes, { ...ending, cause: ACCESS_UNCHECKED_CAUSE }, { error });
}

/** Whether an error is the refusal of a person whose access is no longer the one the work was asked under. */
export function isAccessRefusal(error: unknown): boolean {
  if (!(error instanceof ExtensionRefusal)) return false;
  return error.code === 'UNAUTHENTICATED' || error.code === 'ACCESS_DENIED' || error.code === 'NOT_FOUND' || (error.code === 'CONFLICT' && error.reason === 'read-access-changed');
}

/** Whether the turn was stopped because the person's access is no longer the one it was made under. */
function lostAccess(request: ExtensionRequest, outcome: { readonly answer: AssistantTurnAnswer } | { readonly error: unknown }): boolean {
  return isAccessRefusal(request.signal.reason instanceof ExtensionRefusal ? request.signal.reason : 'error' in outcome ? outcome.error : undefined);
}

/** Looks at the person once more and gives what the look threw, or nothing where they are as they were. */
const lookedAgain = (request: ExtensionRequest): Promise<{ readonly error: unknown } | undefined> =>
  Promise.resolve()
    .then(() => request.confirmBeforeKeeping?.())
    .then(
      () => undefined,
      (error: unknown) => ({ error }),
    );

/** Whether the closing event of the turn is stored on the durable writer; the turn's thread text and the reply texts of its record are written only when it is, for the person as they are then. */
async function close(request: ExtensionRequest, options: TurnAuditOptions, notes: TurnNotes, outcome: { readonly answer: AssistantTurnAnswer } | { readonly error: unknown }): Promise<boolean> {
  const { started } = notes;
  if (started === undefined) return true;
  const logger = options.logger();
  let ending: Ending | undefined;
  try {
    ending = endingFor(request, notes, outcome);
  } catch {
    ending = undefined;
  }
  // the run row ends with the turn's outcome before the closing event says it
  notes.run?.finish(ending?.outcome ?? 'failed', notes.calls + (notes.summaryCalls ?? 0));
  let event: AuditEvent;
  try {
    if (ending === undefined) throw new Error('the turn has no ending');
    // a detail the contract does not accept (a free string, a bad count) throws here: it is never stored
    event = closingEvent(request, started, ending.result, detailOf(notes, ending));
  } catch {
    // an event that cannot be built is counted as failed and logged by its ids where the application can
    notes.run?.settle(false);
    try {
      if (request.audit.failed === undefined) logger?.warn({ event: TURN_EVENT_NOT_BUILT, action: TURN_CLOSED_ACTION, traceId: request.traceId }, 'the closing event of an assistant turn could not be built');
      else request.audit.failed({ actorId: request.principalId, actorRole: request.principalRole, action: TURN_CLOSED_ACTION, result: 'failed', sourceId: started.sourceId, investigationId: started.investigationId, traceId: request.traceId });
    } catch {
      // a logger or a counter that fails changes nothing
    }
    return false;
  }
  try {
    const writer = options.durable();
    if (writer === undefined) throw new Error('no durable audit writer is attached');
    await writer.record(event);
  } catch {
    notes.run?.settle(false);
    notes.eventLost ??= TURN_CLOSED_ACTION;
    return false;
  }
  // nothing of the turn is kept for access that has changed or ended, whether a check of the turn, the look at its person or a read of its own found it
  const lost = notes.access?.differs === true || ending?.cause === 'read-access-changed' || lostAccess(request, outcome) || ('error' in outcome && gateCodeOf(outcome.error) === 'NOT_FOUND');
  // the event may have waited for its writer, so the person is looked at again before anything else of the turn is kept
  const late = notes.unconfirmed === undefined && !lostAccess(request, outcome) && ('answer' in outcome || notes.calls > 0) ? await lookedAgain(request) : undefined;
  if (late !== undefined) {
    notes.late = late;
    notes.unconfirmed = unconfirmedBy(late.error);
    await putBack(notes);
  }
  // the replies were made from what was read: none is kept unless the person's access was checked, and again where the write has waited
  notes.run?.settle(notes.unconfirmed === undefined && !lost, () => lookedAgain(request).then((refused) => refused === undefined));
  const unshown = late !== undefined && 'answer' in outcome ? outcome.answer : 'error' in outcome ? notes.unshown : undefined;
  const failed = late?.error ?? ('error' in outcome ? outcome.error : undefined);
  if (notes.unconfirmed === 'unread' && unshown !== undefined) storeUnchecked(request, notes, unshown, failed);
  else if (late === undefined && ending !== undefined) storeThread(request, notes, ending, outcome);
  return true;
}

/** The one refusal row of a turn: attempted once, whatever the number of events of the turn that could not be stored; a refused model call counts only when the turn ended in an error. */
async function refuse(request: ExtensionRequest, options: TurnAuditOptions, notes: TurnNotes, errored: boolean): Promise<void> {
  const { started } = notes;
  if (started === undefined) return;
  const callRefused = errored && notes.refusedCall !== undefined;
  if (notes.eventLost === undefined && !callRefused) return;
  const action = notes.eventLost ?? TURN_CLOSED_ACTION;
  await options.refusals?.record({ facts: notes.refusedCall ?? {}, closing: refusalRowOf(request, action, started), ids: { ...(notes.route === undefined ? {} : { route: notes.route }), ...(notes.thread === undefined ? {} : { turnId: notes.thread.turnId }) } });
}

export interface TurnAuditOptions {
  /** The application's durable writer as it is at the moment of the call; the closing event is stored on it before the answer is released. */
  readonly durable: () => AuditSink | undefined;
  readonly logger: () => ExtensionLogger | undefined;
  /** Stores the refusal row of a turn refused for an unrecorded model call. */
  readonly refusals?: RefusalRecorder;
  readonly runs?: TurnRunDeps['runs'];
  readonly settings?: TurnRunDeps['settings'];
  readonly now?: () => number;
  readonly threads?: TurnThreadDeps['threads'];
  readonly records?: TurnThreadDeps['queue'];
}

/** Inside the turn, so that what is written of it names its run; one that fails leaves the row as it is. */
const putBack = (notes: TurnNotes): Promise<void> =>
  scope.run(notes, async () => {
    for (const undo of notes.undo.splice(0).reverse()) await undo().catch(() => undefined);
  });

/** Wraps the handler of a turn: one closing event when the turn that passed its first checks ends, whatever the end. The handler's answer or failure goes on as it was. */
export function withTurnAudit(options: TurnAuditOptions, handler: (request: ExtensionRequest) => Promise<AssistantTurnAnswer>): (request: ExtensionRequest) => Promise<AssistantTurnAnswer> {
  const runDeps: TurnRunDeps = { runs: options.runs ?? (() => undefined), settings: options.settings ?? (() => undefined), now: options.now ?? Date.now, logger: options.logger };
  const threadDeps: TurnThreadDeps = { threads: options.threads ?? (() => undefined), queue: options.records ?? (() => undefined), now: options.now ?? Date.now, logger: options.logger };
  return async (request) => {
    const notes: TurnNotes = { request, calls: 0, undo: [], logger: options.logger, open: (started) => createTurnRun(runDeps, request, started), openThread: (started) => openTurnThread(threadDeps, request, started) };
    let answer: AssistantTurnAnswer;
    try {
      answer = await scope.run(notes, async () => {
        const made = await handler(request);
        // checks still queued for parts of a stream may not have answered yet: the turn is closed and kept only for the person as they are now
        try {
          await request.confirmBeforeKeeping?.();
        } catch (error) {
          notes.unconfirmed = unconfirmedBy(error);
          notes.unshown = made;
          throw error;
        }
        return made;
      });
    } catch (error) {
      // a turn that failed after a reply still holds the reply for its record, which is a text made from what was read
      if (notes.unconfirmed === undefined && (notes.calls > 0 || notes.undo.length > 0) && !lostAccess(request, { error })) {
        const unconfirmed = await request.confirmBeforeKeeping?.().then(() => undefined, unconfirmedBy);
        if (unconfirmed !== undefined) notes.unconfirmed = unconfirmed;
      }
      if (notes.unconfirmed !== undefined || lostAccess(request, { error }) || rulesFailureOf(error) !== undefined) await putBack(notes);
      // a turn that ended in an error released no data: its event is stored, or counted, and the error goes on as it was
      await close(request, options, notes, { error });
      await refuse(request, options, notes, true);
      throw error;
    }
    const closed = await close(request, options, notes, { answer });
    await refuse(request, options, notes, false);
    // access that changed, or could not be read, after the event was stored releases nothing
    if (notes.late !== undefined) throw notes.late.error;
    if (closed) return answer;
    // the answer is released only when it is one of the classified bookkeeping answers; every other one is withheld
    const released = bookkeepingAnswerOf(answer);
    if (released !== undefined) return released;
    throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
  };
}
