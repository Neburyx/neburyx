import {
  ASK_REFUSAL_SENTENCES,
  ASK_RUN_PARAMS_LABEL,
  ASK_SAVED_PATTERN_INTENT,
  ERROR_CODES,
  SAVED_PATTERN_TEMPLATE_ID,
  ExtensionRefusal,
  FILE_QUERY_REASONS,
  askAnswerSchema,
  askContinueRequestSchema,
  askQuestionRequestSchema,
  bindQueryIntent,
  bindTemplateIntent,
  isHeavyResult,
  type AskAnswer,
  type AskEntities,
  type AskFolder,
  type AskPatternListing,
  type AskPatternOffer,
  type AskIntent,
  type AskRefusalCause,
  type AskRunAuditDetail,
  type AskRun,
  type AskRunInput,
  type AssistantThreadTurnWrite,
  type AskRunResult,
  type AuditEvent,
  type AuditSink,
  type AuditResult,
  type ExtensionLogger,
  type ExtensionRefusalFields,
  type ExtensionRequest,
  type ExtensionRoute,
  isAccessChanged,
} from '@neburyx/contracts';
import { gateClientOf, type GateClient } from '@neburyx/ee-ai-runtime';
import { createHash, randomUUID } from 'node:crypto';
import { isAuditUnavailableError } from '../audit-unavailable.js';
import { refusalFactsOf, refusalRowOf, type RefusalRecorder } from '../audit-refusal.js';
import { buildPatternCatalog, type BuiltPatternCatalog } from '../patterns/index.js';
import { summarizeRun } from './run-summary.js';
import { heldBindings } from '../assistant/told.js';
import { currentRunId, isReplaying, noteElements, noteEventLost, noteRun } from '../assistant/turn-audit.js';
import { summaryOfFileQuery, summaryOfRun } from '../summary/attach.js';
import { canonicalText } from './canonical.js';
import { refusalOfValues } from './written-values.js';
import { issueContinueToken, openContinueToken } from './continue-token.js';
import { issuedAccessOf, itemAccessOf, type ItemAccess } from './item-access.js';
import type { RunStore } from './run-store.js';

const ASK_QUESTION_URL = '/v1/ask';
const ASK_CONTINUE_URL = '/v1/ask/continue';
const ASK_QUESTION_ACTION = 'ask.question';
const ASK_CONTINUE_ACTION = 'ask.continue';

/** The event of the warning logged when the row of a run could not be written. */
const RUN_NOT_RECORDED_EVENT = 'ask-run-not-recorded';

export interface QuestionRouteOptions {
  readonly folder: () => AskFolder | undefined;
  readonly runs: () => RunStore | undefined;
  readonly logger: () => ExtensionLogger | undefined;
  /** The application's durable writer as it is at the moment of the call; the closing event of an answer is stored on it before the answer is released, and with none attached the answer is refused. */
  readonly durable: () => AuditSink | undefined;
  /** Stores, once, the refusal row of a question whose model call could not be recorded. */
  readonly refusals?: RefusalRecorder;
  /** The clock, in milliseconds since the epoch; a test moves it. */
  readonly now?: () => number;
}

type Entities = AskEntities;
export type Capabilities = { readonly askRunner: NonNullable<GateClient['runner']>; readonly signText: NonNullable<ExtensionRequest['signText']>; readonly askSourceReadable: NonNullable<GateClient['sourceReadable']> };

const unsupported = (): ExtensionRefusal => new ExtensionRefusal({ code: 'ASK_UNSUPPORTED', reason: 'not-in-this-edition' });

export function capabilitiesOf(request: ExtensionRequest): Capabilities {
  const { runner, sourceReadable } = gateClientOf(request);
  const { signText } = request;
  if (runner === undefined || signText === undefined || sourceReadable === undefined) throw unsupported();
  return { askRunner: runner, signText, askSourceReadable: sourceReadable };
}

export const refusal = (cause: AskRefusalCause, more: Partial<Extract<AskAnswer, { refused: unknown }>['refused']> = {}): Extract<AskAnswer, { refused: unknown }> => ({ refused: { cause, sentence: ASK_REFUSAL_SENTENCES[cause], ...more } });

/** A fingerprint of what an intent runs: its kind, template and settings or the hash of its query, and its parameters; a token issued for another definition does not continue this one. */
export const definitionOf = (found: AskIntent): string =>
  createHash('sha256')
    .update(canonicalText(found.kind === 'query' ? ['query', found.query.sha256, found.parameters] : ['template', found.template, found.settings, found.parameters]))
    .digest('hex');

/** The code of a refusal as an audit cause: lower case with dashes. */
const causeOfCode = (code: string): NonNullable<AskRunAuditDetail['cause']> => code.toLowerCase().replace(/_/g, '-') as NonNullable<AskRunAuditDetail['cause']>;

export type EventOptions = Pick<QuestionRouteOptions, 'durable' | 'refusals'>;

/**
 * Whether a refusal of Ask is bookkeeping: made before any source was read, from what the person wrote and the extension's own configuration, so that it holds nothing of a source. Every cause is listed, and a cause
 * that is added must be classified here before the code compiles. A refusal that is bookkeeping is released with the writer down, with only its cause and its standing sentence; any other states the outcome of a read of
 * the source (nothing found, a value that is not an element, the run itself) and is an answer.
 */
const BOOKKEEPING_CAUSES: Readonly<Record<AskRefusalCause, boolean>> = {
  'no-intent': true,
  'unknown-intent': true,
  'bad-reply': true,
  'model-declined': true,
  'model-failed': true,
  'no-ask-for-source': true,
  unavailable: true,
  'missing-inputs': true,
  'extra-inputs': true,
  'invalid-inputs': true,
  'nothing-found': false,
  'value-not-fit': false,
};

export const bookkeepingCauses = (): readonly AskRefusalCause[] => (Object.keys(BOOKKEEPING_CAUSES) as AskRefusalCause[]).filter((cause) => BOOKKEEPING_CAUSES[cause]);

/** The closing event of a delivery, stored on the durable writer before anything is released; a writer that is not attached, that rejects or that times out refuses the delivery. The lost event is noted on the turn it belongs to, which records its one refusal; outside a turn it is recorded here, once. */
async function writeEvent(options: EventOptions, request: ExtensionRequest, action: string, result: AuditResult, sourceId: string | undefined, detail: AskRunAuditDetail): Promise<void> {
  const runId = currentRunId();
  const event: AuditEvent = {
    actorId: request.principalId,
    actorRole: request.principalRole,
    action,
    result,
    ...(sourceId === undefined ? {} : { sourceId }),
    traceId: request.traceId,
    ...(detail.intent === undefined ? {} : { resourceType: 'ask-intent', resourceRef: detail.intent }),
    detail: { askRun: { ...detail, ...(runId === undefined ? {} : { runId }), ...(isReplaying() ? { replay: true as const } : {}) } },
  };
  try {
    const writer = options.durable();
    if (writer === undefined) throw new Error('no durable audit writer is attached');
    await writer.record(event);
  } catch {
    if (!noteEventLost(action)) await options.refusals?.record({ facts: {}, closing: refusalRowOf(request, action, sourceId === undefined ? {} : { sourceId }) });
    throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
  }
}

/** The event of a refusal made before any source was read: when it cannot be stored the loss is recorded once by `writeEvent` (by the turn when it is inside one) and the refusal goes on; false then. */
export async function bookkeepEvent(options: EventOptions, request: ExtensionRequest, action: string, sourceId: string | undefined, detail: AskRunAuditDetail): Promise<boolean> {
  try {
    await writeEvent(options, request, action, 'refused', sourceId, detail);
    return true;
  } catch {
    return false;
  }
}

/** The refusal with its event: a bookkeeping refusal whose event cannot be stored is given with only its cause and standing sentence; any other refusal is withheld as AUDIT_UNAVAILABLE. */
async function releaseRefusal(options: EventOptions, request: ExtensionRequest, action: string, sourceId: string | undefined, detail: AskRunAuditDetail, answer: Extract<AskAnswer, { refused: unknown }>): Promise<AskAnswer> {
  const { cause, sentence } = answer.refused;
  if (!BOOKKEEPING_CAUSES[cause]) {
    await writeEvent(options, request, action, 'refused', sourceId, detail);
    return answer;
  }
  return (await bookkeepEvent(options, request, action, sourceId, detail)) ? answer : { refused: { cause, sentence } };
}

async function writeRow(runs: RunStore | undefined, logger: ExtensionLogger | undefined, row: Omit<Parameters<RunStore['record']>[0], 'id'>): Promise<void> {
  if (runs === undefined) return;
  try {
    await runs.record({ id: randomUUID(), ...row });
  } catch {
    try {
      logger?.warn({ event: RUN_NOT_RECORDED_EVENT }, 'the row of a run of Ask could not be written');
    } catch {
      // a logger that fails changes nothing
    }
  }
}

/** The saved patterns of one question: the catalog the classifier was shown, its keys, and the offers they stand for. */
interface PatternContext {
  readonly built: BuiltPatternCatalog;
  readonly listing: AskPatternListing;
}

export interface Execution {
  readonly request: ExtensionRequest;
  readonly capabilities: Capabilities;
  readonly options: QuestionRouteOptions;
  readonly sourceId: string;
  readonly mask: boolean;
  readonly intent: string;
  readonly entities: Entities;
  readonly continuing: boolean;
  readonly action: string;
  /** Of a run for a thread: the investigation, which a continue token binds. */
  readonly investigationId?: string;
  /** The access a continue token of this run binds, where the caller read it already; absent, it is read before the source is. */
  readonly access?: ItemAccess;
  /** Of a question: the saved patterns the classifier was shown. */
  readonly patterns?: PatternContext;
  /** Of a continue of a saved pattern: the pattern the route found by its id. */
  readonly offer?: AskPatternOffer;
  /** The roles whose value is an element the server resolved from a key or read again through the gate: they are not looked up again as a written value is. */
  readonly keyedRoles?: readonly string[];
}

/** What a run needs once an intent is bound: the audit detail, what the runner runs, the parameters the summary reads, the entities as they are answered, the fingerprint of the definition and, for a saved pattern, its label. */
interface Prepared {
  readonly base: AskRunAuditDetail;
  readonly input: AskRunInput;
  readonly params: unknown;
  readonly templateId: AskRunAuditDetail['templateId'];
  readonly definition: string;
  readonly entities: Entities;
  /** The element each parameter of the intent resolved to, found where the intent's settings place the parameter; a value that did not resolve to an element has none. */
  readonly bindings?: AssistantThreadTurnWrite['entities'];
  readonly patternName?: string;
  /** The plain-words label the operator gave the folder intent, when it has one. */
  readonly label?: string;
}

const PATTERN_ID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A fingerprint of the pattern a token was issued for: its id and its version, so an edited pattern is not continued by an old token. */
export const patternDefinitionOf = (offer: AskPatternOffer): string => createHash('sha256').update(canonicalText([ASK_SAVED_PATTERN_INTENT, offer.id, offer.version])).digest('hex');

/** The answer for entities that are not the intent's parameters (or do not fit the template): nothing runs, and the event holds the cause. It names only inputs the intent declares: any other name is text of the model's. */
async function refusedBinding(run: Execution, base: AskRunAuditDetail, bound: { readonly cause: AskRefusalCause; readonly parameters: readonly string[]; readonly found: readonly string[]; readonly missing: readonly string[] }): Promise<AskAnswer> {
  return releaseRefusal(run.options, run.request, run.action, run.sourceId, { ...base, cause: bound.cause }, refusal(bound.cause, { intent: run.intent, parameters: [...bound.parameters], found: bound.found.filter((name) => bound.parameters.includes(name)), missing: [...bound.missing] }));
}

const isPrepared = (value: Prepared | AskAnswer): value is Prepared => 'input' in value;

/** Binds the entities of an intent of the folder: a query or a template. */
async function prepareFolderIntent(run: Execution): Promise<Prepared | AskAnswer> {
  const { request, options, sourceId, intent: name, entities } = run;
  const found = options.folder()?.intent(sourceId, name);
  if (found === undefined) {
    const detail: AskRunAuditDetail = { kind: 'template', outcome: 'refused', cause: run.continuing ? 'continue-invalid' : 'unknown-intent' };
    if (run.continuing) {
      await bookkeepEvent(options, request, run.action, sourceId, detail);
      throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: 'continue-invalid' });
    }
    return releaseRefusal(options, request, run.action, sourceId, detail, refusal('unknown-intent'));
  }
  const base: AskRunAuditDetail = { intent: name, kind: found.kind === 'query' ? 'query' : 'template', outcome: 'refused', ...(found.kind === 'query' ? { querySha256: found.query.sha256 } : {}) };
  if (found.kind === 'query') {
    const bound = bindQueryIntent(found, entities);
    if (!bound.ok) return refusedBinding(run, base, bound);
    return { base, input: { fileQuery: { intent: name, values: bound.values } }, params: bound.values, templateId: undefined, definition: definitionOf(found), entities, ...(found.label === undefined ? {} : { label: found.label }) };
  }
  const bound = bindTemplateIntent({ template: found.template as Parameters<typeof bindTemplateIntent>[0]['template'], parameters: found.parameters, settings: found.settings }, entities);
  if (!bound.ok) return refusedBinding(run, base, bound);
  return { base, input: { templateId: bound.template, params: bound.params }, params: bound.params, templateId: bound.template, definition: definitionOf(found), entities, ...(found.label === undefined ? {} : { label: found.label }), bindings: bindingsOf(sourceId, found.settings, bound.params) };
}

/** Binds the entities of the intent `saved-pattern`: the key of a pattern of this question's catalog (or, on a continue, the id of the pattern the route found), and the anchor when the pattern asks for one. */
async function prepareSavedPattern(run: Execution): Promise<Prepared | AskAnswer> {
  const { request, entities } = run;
  const unresolved: AskRunAuditDetail = { intent: ASK_SAVED_PATTERN_INTENT, kind: 'template', outcome: 'refused', templateId: SAVED_PATTERN_TEMPLATE_ID };
  let offer = run.offer;
  if (offer === undefined) {
    const { patterns } = run;
    if (patterns === undefined) {
      return releaseRefusal(run.options, request, run.action, run.sourceId, { intent: ASK_SAVED_PATTERN_INTENT, kind: 'template', outcome: 'refused', cause: 'unknown-intent' }, refusal('unknown-intent'));
    }
    const key = entities['pattern'];
    if (key === undefined) {
      const found = Object.keys(entities);
      return refusedBinding(run, unresolved, { cause: 'missing-inputs', parameters: ['pattern'], found, missing: ['pattern'] });
    }
    const target = patterns.built.targets.get(key);
    offer = target === undefined ? undefined : patterns.listing.offers.find((candidate) => candidate.id === target.id && candidate.version === target.version);
    if (offer === undefined) {
      return releaseRefusal(run.options, request, run.action, run.sourceId, { ...unresolved, cause: 'nothing-found' }, refusal('nothing-found', { intent: run.intent }));
    }
  }
  const asked = offer.projection.startingEntity === 'asked';
  const parameters = asked ? ['pattern', 'anchor'] : ['pattern'];
  const found = Object.keys(entities);
  const missing = parameters.filter((name) => !found.includes(name));
  const extra = found.filter((name) => !parameters.includes(name));
  const base: AskRunAuditDetail = { ...unresolved, patternId: offer.id, patternVersion: offer.version };
  if (missing.length > 0 || extra.length > 0) return refusedBinding(run, base, { cause: missing.length > 0 ? 'missing-inputs' : 'extra-inputs', parameters, found, missing });
  const anchor = entities['anchor'];
  const params = { patternId: offer.id, patternVersion: offer.version, ...(asked && anchor !== undefined ? { ref: { entityType: offer.projection.anchorType, stableId: anchor } } : {}) };
  return {
    base,
    input: { templateId: SAVED_PATTERN_TEMPLATE_ID, params },
    params,
    templateId: SAVED_PATTERN_TEMPLATE_ID,
    definition: patternDefinitionOf(offer),
    entities: { pattern: offer.id, ...(anchor === undefined ? {} : { anchor }) },
    bindings: asked && anchor !== undefined ? [{ role: 'anchor', ref: { sourceId: run.sourceId, entityType: offer.projection.anchorType, stableId: anchor } }] : [],
    patternName: offer.name,
  };
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The elements the parameters of a template intent resolved to: the settings of the intent place a parameter as `{ entityType, stableId: '$role' }`, and the bound parameters hold the entity of the same place, so each
 * role gets the element of its own place (both ends of a path, and equal values of two roles, each keep their own).
 */
function bindingsOf(sourceId: string, settings: unknown, params: unknown): AssistantThreadTurnWrite['entities'] {
  const found: AssistantThreadTurnWrite['entities'] = [];
  const walk = (setting: unknown, bound: unknown): void => {
    if (Array.isArray(setting) && Array.isArray(bound)) {
      setting.forEach((entry, index) => walk(entry, bound[index]));
      return;
    }
    if (!isRecord(setting) || !isRecord(bound)) return;
    const placed = setting['stableId'];
    const entityType = bound['entityType'];
    const stableId = bound['stableId'];
    if (typeof placed === 'string' && placed.startsWith('$') && typeof entityType === 'string' && typeof stableId === 'string') {
      found.push({ role: placed.slice(1), ref: { sourceId, entityType, stableId } });
      return;
    }
    for (const name of Object.keys(setting)) walk(setting[name], bound[name]);
  };
  walk(settings, params);
  return found;
}

/** Runs one intent of a source that the caller may read: binds the entities, runs it through the gate, and writes the event, the row and the summary in that order. */
/** The refusal for the first value of the bound roles that is not an element of the type its role needs, or undefined: the roles the server resolved are left out, and an edition with no read of elements for the route does not check. */
async function refusalForUnfitValues(run: Execution, bindings: NonNullable<Prepared['bindings']>): Promise<AskAnswer | undefined> {
  const { request } = run;
  const readSource = request.readSourceElements;
  const descriptions = request.typeDescriptions?.(run.sourceId);
  const mapped = descriptions?.entityTypes.map((entry) => entry.type);
  // a role that names a type the mapping does not have is not a value to look up: the gate refuses the type as it always did
  const values = bindings.filter((binding) => !(run.keyedRoles ?? []).includes(binding.role) && (mapped === undefined || mapped.length === 0 || mapped.includes(binding.ref.entityType))).map((binding) => ({ role: binding.role, value: binding.ref.stableId, needed: binding.ref.entityType }));
  if (readSource === undefined) return undefined;
  return refusalOfValues({ sourceId: run.sourceId, mask: run.mask, signal: request.signal, intent: run.intent, values, descriptions, hidden: request.hiddenTypes?.(run.sourceId), readSource });
}

export async function execute(run: Execution): Promise<AskAnswer> {
  const { request, capabilities, options, sourceId, intent: name } = run;
  const logger = options.logger();
  const prepared = run.intent === ASK_SAVED_PATTERN_INTENT ? await prepareSavedPattern(run) : await prepareFolderIntent(run);
  if (!isPrepared(prepared)) return prepared;
  const { base, input, params, templateId, entities } = prepared;
  const paramsHash = capabilities.signText(canonicalText([ASK_RUN_PARAMS_LABEL, 1, name, entities]));
  const started = (options.now ?? Date.now)();
  // a run that repeats one that resolved does not look its values up again; every other value the person (or the model on their behalf) wrote is looked up through the gate before anything runs
  let unfit: AskAnswer | undefined;
  const detail = { ...base, ...(templateId === undefined ? {} : { templateId }), paramsHash };
  const elapsedSince = (): number => Math.max(0, (options.now ?? Date.now)() - started);
  // the look at the values is the run's first read, so the person is read again ahead of it
  if (!run.continuing && (prepared.bindings ?? []).length > 0) {
    try {
      await request.confirmPerson?.();
    } catch (error) {
      await thrownRun(run, error, detail, elapsedSince(), logger);
      throw error;
    }
  }
  try {
    unfit = run.continuing ? undefined : await refusalForUnfitValues(run, prepared.bindings ?? []);
  } catch (error) {
    // a lookup that fails (a source error, a timeout, the gate's refusal) is a run that failed: one event with the outcome and the cause of the error, never a value, and the error goes on as it was
    if (isAccessChanged(error)) await changedRun(run, detail, elapsedSince(), logger);
    else await failedRun(run, error, detail, elapsedSince(), logger);
    throw error;
  }
  if (unfit !== undefined) {
    await writeEvent(options, request, run.action, 'refused', sourceId, { ...base, ...(templateId === undefined ? {} : { templateId }), outcome: 'refused', cause: 'value-not-fit', ...('refused' in unfit && unfit.refused.valueNotFit !== undefined ? { valueKind: unfit.refused.valueNotFit.kind } : {}) });
    return unfit;
  }
  noteRun({ intent: name, ...(templateId === undefined ? {} : { templateId }), paramsHash });
  // read before the source is, so that a token never says a later access than its result was read under
  const access = run.access ?? (await issuedAccessOf(request, sourceId));
  let outcome: AskRun;
  try {
    outcome = await capabilities.askRunner({ sourceId, mask: run.mask }).run(input, run.continuing ? { continue: true } : undefined);
  } catch (error) {
    // a failure that is not one of the gate's refusals (a source failure, a timeout, the refusal of a read transaction): the run is audited as failed with the code of the error, never a value, and the error goes on as it was; the look at the person before a read throws its refusal here too
    await thrownRun(run, error, detail, elapsedSince(), logger);
    throw error;
  }
  const elapsedMs = Math.max(0, (options.now ?? Date.now)() - started);
  /** The elements the parameters name that the person already has: what the turn keeps of a run that has given them nothing. */
  const alreadyHeld = () => heldBindings(request, sourceId, options.folder()?.intent(sourceId, name), prepared.bindings ?? []);
  if (outcome.status === 'refused') return refusedRun(run, outcome.refusal, { ...base, ...(templateId === undefined ? {} : { templateId }), paramsHash }, elapsedMs, logger);
  const result: AskRunResult = outcome.result;
  // what the source answered is recorded as the run's outcome only while the person is still who they were when it was asked
  try {
    await request.confirmBeforeKeeping?.();
  } catch (error) {
    await thrownRun(run, error, detail, elapsedMs, logger);
    throw error;
  }
  // a file query that returned nothing answers as a template run that finds nothing does, and is not recorded as a run
  if (result.templateId === 'file-query' && result.result.nodes.length === 0 && result.result.edges.length === 0) {
    return releaseRefusal(options, request, run.action, sourceId, { ...base, ...(templateId === undefined ? {} : { templateId }), paramsHash, outcome: 'refused', cause: 'nothing-found', rowCount: 0 }, refusal('nothing-found', { intent: name }));
  }
  // a path search that found no path between two entities that exist has nothing to cite: it answers as a query that returns nothing does
  if (result.templateId === 'shortest-paths' && result.result.status === 'ok' && result.result.paths.length === 0) {
    noteElements(alreadyHeld());
    return releaseRefusal(options, request, run.action, sourceId, { ...base, ...(templateId === undefined ? {} : { templateId }), paramsHash, outcome: 'refused', cause: 'nothing-found', rowCount: 0 }, refusal('nothing-found', { intent: name }));
  }
  const heavy = isHeavyResult(result);
  // a heavy stop has given nothing yet either
  noteElements(heavy ? alreadyHeld() : (prepared.bindings ?? []));
  const { rowCount, partial } = summarizeRun(result);
  const answerOutcome = heavy || partial ? 'partial' : 'complete';
  await writeEvent(options, request, run.action, answerOutcome === 'partial' ? 'partial' : 'success', sourceId, { ...base, outcome: answerOutcome, ...(templateId === undefined ? {} : { templateId }), paramsHash, rowCount });
  if (!heavy) await writeRow(options.runs(), logger, { actorId: request.principalId, intent: name, outcome: answerOutcome, rowCount, elapsedMs });
  const summary = heavy ? undefined : result.templateId === 'file-query' ? summaryOfFileQuery(result.result, sourceId, logger) : summaryOfRun(result, { sourceId, params }, logger);
  const continueToken = heavy ? issueContinueToken(capabilities.signText, { principalId: request.principalId, sourceId, intent: name, definition: prepared.definition, entities, mask: run.mask, access, ...(run.investigationId === undefined ? {} : { investigationId: run.investigationId }) }, (options.now ?? Date.now)()) : undefined;
  return { answered: { intent: name, entities, outcome: answerOutcome, result, ...(summary === undefined ? {} : { summary }), ...(continueToken === undefined ? {} : { continueToken }), ...(prepared.patternName === undefined ? {} : { patternName: prepared.patternName }), ...(prepared.label === undefined ? {} : { label: prepared.label }) } };
}

/** The code of an error as an audit cause: the lower-case form of its error code when it has one the product knows, and an internal error otherwise. */
function causeOfError(error: unknown): NonNullable<AskRunAuditDetail['cause']> {
  const code: unknown = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && (ERROR_CODES as readonly string[]).includes(code) ? causeOfCode(code) : 'internal-error';
}

/** A question whose access changed while it ran: nothing of it is answered; the event says refused, and the row of the run is one the gate failed. */
async function changedRun(run: Execution, detail: AskRunAuditDetail, elapsedMs: number, logger: ExtensionLogger | undefined): Promise<void> {
  await writeEvent(run.options, run.request, run.action, 'refused', run.sourceId, { ...detail, outcome: 'refused', cause: 'read-access-changed' });
  await writeRow(run.options.runs(), logger, { actorId: run.request.principalId, intent: run.intent, outcome: 'failed', rowCount: 0, elapsedMs });
}

/** What the event of a question says it was refused for, when the look at its person refused it. */
const causeOfLook = (error: unknown): NonNullable<AskRunAuditDetail['cause']> => (isAccessChanged(error) ? 'read-access-changed' : causeOfError(error));

/** The look at the person before the question has an intent. A refusal keeps its answer when its event cannot be stored; a look that could not be made goes on as it was. */
async function lookAtPerson(options: QuestionRouteOptions, request: ExtensionRequest, action: string, sourceId: string): Promise<void> {
  try {
    await request.confirmPerson?.();
  } catch (error) {
    if (error instanceof ExtensionRefusal) await bookkeepEvent(options, request, action, sourceId, { kind: 'template', outcome: 'refused', cause: causeOfLook(error) });
    throw error;
  }
}

/** The refusals a look at the person answers with besides changed access: signed out or disabled, a source lost, a right lost. */
const LOST_ACCESS_CODES: readonly string[] = ['UNAUTHENTICATED', 'NOT_FOUND', 'ACCESS_DENIED'];

/** A run that threw: refused where the look at its person refused it before a read, failed otherwise; the row of the run is one that failed either way. */
async function thrownRun(run: Execution, error: unknown, detail: AskRunAuditDetail, elapsedMs: number, logger: ExtensionLogger | undefined): Promise<void> {
  if (!(error instanceof ExtensionRefusal && (isAccessChanged(error) || LOST_ACCESS_CODES.includes(error.code)))) return failedRun(run, error, detail, elapsedMs, logger);
  await bookkeepEvent(run.options, run.request, run.action, run.sourceId, { ...detail, outcome: 'refused', cause: causeOfLook(error) });
  await writeRow(run.options.runs(), logger, { actorId: run.request.principalId, intent: run.intent, outcome: 'failed', rowCount: 0, elapsedMs });
}

/** A run that failed without being refused: one event of the question with the outcome `failed` and its cause, and the row of the run as failed. An event that cannot be written fails the call as the audit's own failure. */
async function failedRun(run: Execution, error: unknown, detail: AskRunAuditDetail, elapsedMs: number, logger: ExtensionLogger | undefined): Promise<void> {
  await writeEvent(run.options, run.request, run.action, 'failed', run.sourceId, { ...detail, outcome: 'failed', cause: causeOfError(error) });
  await writeRow(run.options.runs(), logger, { actorId: run.request.principalId, intent: run.intent, outcome: 'failed', rowCount: 0, elapsedMs });
}

/**
 * A run the gate refused: an anchor that is not there is an answer (nothing found); a source the person may no longer read is not, though the gate answers both as not found. Any other is recorded as a failed run, audited and given back as the gate gives it. The event of a file query the gate refused by a
 * rule says refused, with that rule as the cause, so that a reader of the audit does not take a refusal on purpose for a fault; the row of the run knows no refusal and stays failed.
 */
async function refusedRun(run: Execution, fields: ExtensionRefusalFields, detail: AskRunAuditDetail, elapsedMs: number, logger: ExtensionLogger | undefined): Promise<AskAnswer> {
  let readable: boolean | undefined;
  try {
    readable = fields.code === 'NOT_FOUND' ? await run.request.sourceReadable?.(run.sourceId) : undefined;
  } catch (error) {
    await failedRun(run, error, detail, elapsedMs, logger);
    throw error;
  }
  if (fields.code === 'NOT_FOUND' && readable !== false) {
    return releaseRefusal(run.options, run.request, run.action, run.sourceId, { ...detail, outcome: 'refused', cause: 'nothing-found' }, refusal('nothing-found', { intent: run.intent }));
  }
  if (isAccessChanged(fields)) {
    await changedRun(run, detail, elapsedMs, logger);
    throw new ExtensionRefusal(fields);
  }
  const rule = fields.code === 'INVALID_REQUEST' ? FILE_QUERY_REASONS.find((reason) => reason === fields.reason) : undefined;
  const outcome = rule === undefined ? ('failed' as const) : ('refused' as const);
  try {
    await writeEvent(run.options, run.request, run.action, outcome, run.sourceId, { ...detail, outcome, cause: rule ?? causeOfCode(fields.code) });
  } catch (error) {
    // the refusal of a restricted person's query file reads nothing and stands when its event is lost; `writeEvent` has recorded the loss
    if (rule !== 'file-query-restricted') throw error;
  }
  await writeRow(run.options.runs(), logger, { actorId: run.request.principalId, intent: run.intent, outcome: 'failed', rowCount: 0, elapsedMs });
  throw new ExtensionRefusal(fields);
}

/** A check a route makes before the run of its question: where it finds the access changed, the question is audited as refused for that, and the refusal goes on. */
async function beforeRun<T>(options: QuestionRouteOptions, request: ExtensionRequest, action: string, sourceId: string, check: () => Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (error) {
    if (isAccessChanged(error)) await writeEvent(options, request, action, 'refused', sourceId, { kind: 'template', outcome: 'refused', cause: 'read-access-changed' });
    throw error;
  }
}

export function createAskQuestionRoute(options: QuestionRouteOptions): ExtensionRoute {
  return {
    method: 'POST',
    url: ASK_QUESTION_URL,
    refusalAction: ASK_QUESTION_ACTION,
    permission: 'principal',
    capability: 'ai',
    oneDecision: true,
    requestSchema: askQuestionRequestSchema,
    responseSchema: askAnswerSchema,
    answerTags: 'body',
    async handler(request) {
      const capabilities = capabilitiesOf(request);
      const body = askQuestionRequestSchema.parse(request.body);
      const mask = body.mask === true;
      await capabilities.askSourceReadable(body.sourceId);
      if (options.folder()?.source(body.sourceId) === undefined) {
        return releaseRefusal(options, request, ASK_QUESTION_ACTION, body.sourceId, { kind: 'template', outcome: 'refused', cause: 'no-ask-for-source' }, refusal('no-ask-for-source'));
      }
      // the caller's own saved patterns, listed only for a source that has Ask; the classifier is shown their catalog and the route keeps the keys
      const { patterns } = gateClientOf(request);
      const listing = patterns === undefined ? undefined : await beforeRun(options, request, ASK_QUESTION_ACTION, body.sourceId, () => patterns(body.sourceId));
      const built = listing === undefined ? undefined : buildPatternCatalog(listing);
      // the application's classifier: the one it was given, or the extension's own, or the Community default that says it is not available
      const { askClassifier: classifier } = request;
      // the question is sent to the model only for the access the request began with, each try of the call included
      const look = (): Promise<void> => lookAtPerson(options, request, ASK_QUESTION_ACTION, body.sourceId);
      await look();
      let classified;
      try {
        classified = await classifier.classify({ sourceId: body.sourceId, question: body.question, actorId: request.principalId, actorRole: request.principalRole, traceId: request.traceId, hidden: request.hiddenTypes?.(body.sourceId), beforeRetry: look, ...(built === undefined ? {} : { patternCatalog: built.catalog.text }) }, request.signal);
      } catch (error) {
        // the model returned a prompt other than the one sent, so nothing of the call is kept: the one case in which a classification is withheld
        if (isAuditUnavailableError(error)) {
          await options.refusals?.record({ facts: refusalFactsOf(error), closing: refusalRowOf(request, ASK_QUESTION_ACTION, { sourceId: body.sourceId }) });
          throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
        }
        throw error;
      }
      if (!classified.ok) {
        if (classified.cause === 'unavailable') throw unsupported();
        return releaseRefusal(options, request, ASK_QUESTION_ACTION, body.sourceId, { kind: 'template', outcome: 'refused', cause: classified.cause }, refusal(classified.cause));
      }
      return execute({ request, capabilities, options, sourceId: body.sourceId, mask, intent: classified.intent, entities: classified.entities, continuing: false, action: ASK_QUESTION_ACTION, ...(built === undefined || listing === undefined ? {} : { patterns: { built, listing } }) });
    },
  };
}

/** The saved pattern a continue names by its id, as the application offers it to the caller: one that is not there, or that may no longer be run, is undefined. A failure to look is thrown: a refusal of access, a change of it or a record that could not be written is never an expired item. */
export async function patternOf(find: NonNullable<GateClient['findPattern']>, sourceId: string, entities: Entities): Promise<AskPatternOffer | undefined> {
  const id = entities['pattern'];
  return id === undefined || !PATTERN_ID_TEXT.test(id) ? undefined : find(sourceId, id);
}

export function createAskContinueRoute(options: QuestionRouteOptions): ExtensionRoute {
  return {
    method: 'POST',
    url: ASK_CONTINUE_URL,
    refusalAction: ASK_CONTINUE_ACTION,
    permission: 'principal',
    capability: 'ai',
    oneDecision: true,
    requestSchema: askContinueRequestSchema,
    responseSchema: askAnswerSchema,
    answerTags: 'body',
    async handler(request) {
      const capabilities = capabilitiesOf(request);
      const body = askContinueRequestSchema.parse(request.body);
      const mask = body.mask === true;
      // a person with no grant on the source is refused as for any read of it, whatever the token says; a source since removed that they still hold has expired tokens only
      if ((await request.sourceGranted?.(body.sourceId)) === false) await capabilities.askSourceReadable(body.sourceId);
      // read before anything else, so that a change while this request runs is met by the check of the source as one
      const access = await itemAccessOf(request, body.sourceId);
      // a token that is not the person's own for this question, access and masking, or has expired, is turned away before any saved item is read for it
      const issuedFor = openContinueToken(capabilities.signText, body.continueToken, { principalId: request.principalId, sourceId: body.sourceId, intent: body.intent, entities: body.entities, mask, access }, (options.now ?? Date.now)());
      // what it was issued for: the intent of the folder, or the saved pattern the application finds by its id (a pattern that is not one of the caller's, or an id that is not one, is as absent as an intent that is gone)
      let offer: AskPatternOffer | undefined;
      let definition: string | undefined;
      if (body.intent === ASK_SAVED_PATTERN_INTENT) {
        const { findPattern } = gateClientOf(request);
        if (findPattern === undefined) throw unsupported();
        if (issuedFor !== undefined) offer = await beforeRun(options, request, ASK_CONTINUE_ACTION, body.sourceId, () => patternOf(findPattern, body.sourceId, body.entities));
        definition = offer === undefined ? undefined : patternDefinitionOf(offer);
      } else {
        const found = issuedFor === undefined ? undefined : options.folder()?.intent(body.sourceId, body.intent);
        definition = found === undefined ? undefined : definitionOf(found);
      }
      if (definition === undefined || issuedFor?.(definition) !== true) {
        // the source is not named: nothing here says it is configured, and the body's text is the caller's
        await bookkeepEvent(options, request, ASK_CONTINUE_ACTION, undefined, { kind: 'template', outcome: 'refused', cause: 'continue-invalid' });
        throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: 'continue-invalid' });
      }
      await beforeRun(options, request, ASK_CONTINUE_ACTION, body.sourceId, () => capabilities.askSourceReadable(body.sourceId));
      return execute({ request, capabilities, options, sourceId: body.sourceId, mask, intent: body.intent, entities: body.entities, continuing: true, action: ASK_CONTINUE_ACTION, access, ...(offer === undefined ? {} : { offer }) });
    },
  };
}
