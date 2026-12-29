import './tracing-guard-load.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createReadDispatch, createToolSet, createTurnBudget, READS, type AgentControl, type Budget, type ReadToolSpec, type StarterOptions, type ToolImplementation, type ToolOffer, type ToolRefusal, type ToolRequest } from '@neburyx-kit/agent-kit';
import { parseToolResult, type Reader, type ToolResult } from '@neburyx-kit/contracts';
import { AGENT_STEP_FINDINGS_MAX, ASSISTANT_STEP_CODES, ExtensionRefusal, agentStepFindingSchema, assistantStepAuditDetailSchema, rulesFailureOf, type AgentStepFinding, type AssistantStepAuditDetail, type AssistantStepOutcome, type AuditEvent, type AuditResult, type AuditSink, type ElementRefs, type ExtensionRequest } from '@neburyx/contracts';
import { createGateReader, gateClientOf, type GateOperation } from '@neburyx/ee-ai-runtime';
import { checkCeilings, type CeilingLimits, type HostCeilings } from './host-ceilings.js';
import { resolveReferences, type ResolvedReference } from './host-references.js';
import { refsOfCitations, refsOfRead, viewKeysOf, type ReadRecord } from './read-record.js';

const PAGES = 'pages';
const CONCURRENT_READS = 'concurrent-reads';
/** The dimension of a page the dispatch did not fetch because the keys it can add would pass the references the run has left: a page stop of the step, never a limit that ends a run. */
export const RUN_REFERENCES = 'run-references';

type GateCode = 'AUDIT_UNAVAILABLE' | 'NOT_FOUND';

/** The code of a refusal the gate's own error or the extension's carries, when it is one the host treats as its own: the audit failure and the refusal of a source the person may not read. Any other error, whatever it carries, has none. */
export function gateCodeOf(error: unknown): GateCode | undefined {
  if (!(error instanceof Error) || !('code' in error)) return undefined;
  const trusted = error instanceof ExtensionRefusal || error.constructor.name === 'AppError';
  return trusted && (error.code === 'AUDIT_UNAVAILABLE' || error.code === 'NOT_FOUND') ? error.code : undefined;
}

const continuationOf = (result: unknown): string | undefined => {
  const output = (result as { readonly output?: { readonly continuation?: unknown } }).output;
  return typeof output?.continuation === 'string' ? output.continuation : undefined;
};
export const STEP_ACTION = 'assistant.turn.step';
export const UNKNOWN_TOOL_TEXT = 'This tool is not available now.';
const overCeilingText = (ceiling: string): string => `Not run: the ${ceiling} limit of this turn was reached. What was not read is unknown, never counted as none. Answer now with what you have.`;
const REFERENCES_REFUSED_TEXT = JSON.stringify({ status: 'refused', code: 'references-refused' });
const REFERENCES_NOT_RESOLVED_TEXT = JSON.stringify({ status: 'refused', code: 'references-not-resolved' });
const INVALID_ARGUMENTS_TEXT = JSON.stringify({ status: 'failed', code: 'invalid-arguments' });
const keyOfProcess = randomBytes(32);
const NAME_TEXT = /^[A-Za-z0-9._:/-]{1,200}$/;

/** What the run holds already when this turn starts, as the caller counts it; the host stores no run usage. */
interface RunUsage {
  readonly steps: number;
  readonly reads: number;
  readonly rows: number;
}

export type RunCeilings = Partial<Readonly<Record<keyof RunUsage, number>>>;

/** A limit a tool's argument is clamped to when the model asks for more than the server allows. */
interface Clamp {
  readonly argument: string;
  readonly ceiling: string;
  readonly max: number;
}

/** The request with the keys of the turn resolved. A table that cannot be read leaves the keys as they are, and the tool refuses them. */
function resolvedRequest(tool: HostTool, request: ToolRequest): ToolRequest {
  if (tool.resolve === undefined) return request;
  try {
    return { ...request, args: tool.resolve(request.args) };
  } catch {
    return request;
  }
}

export interface HostTool {
  readonly implementation: ToolImplementation;
  /** `pattern` is a read of a pattern through the gate: it takes every path a read takes (admission, pages, the record). */
  readonly kind: 'read' | 'analysis' | 'screening' | 'pattern';
  readonly operation?: string;
  /** The units of the turn's `reads` budget one call is charged (the declared maximum of gate reads of its operation); one when absent. A call that would pass a per-run ceiling with all of them is refused before dispatch. */
  readonly reads?: number;
  readonly clamps?: readonly Clamp[];
  readonly lists?: readonly { readonly listId: string; readonly sha256: string }[];
  /** Counts the step's event records beside the hashed arguments, by name (a count of the references, never a value); given the result too, so a count known only after the run can be named. */
  readonly counts?: (args: Readonly<Record<string, unknown>>, result?: ToolResult) => Readonly<Record<string, number>>;
  /** Names of the mapping (a property, a type) the step used, beside the hashed arguments, by name; never a value, and a name that does not fit the event's label rule is left out. */
  readonly names?: (args: Readonly<Record<string, unknown>>) => Readonly<Record<string, readonly string[]>>;
  /** Plain sentences the host adds to each result of the tool, from the arguments the tool ran with (after the clamps) and the result it gave: what the result alone does not say, such as the relationship types a path search followed. */
  readonly describe?: (args: Readonly<Record<string, unknown>>, result: ToolResult | undefined) => readonly string[];
  /** Recognises a result that is a wait for the analyst's decision (a heavy search, read as an estimate only) and describes what the decision needs: the ends, the estimate, the continue limit, the relationship types it was probed with. A wait is never given to the model as a result. */
  readonly wait?: (args: Readonly<Record<string, unknown>>, result: ToolResult) => Readonly<Record<string, unknown>> | undefined;
  /** The arguments with the keys of the turn the model named replaced by what they stood for: the host parses, records and stores a wait's request from these, so a later decision never depends on a table that has changed. */
  readonly resolve?: (args: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>;
  /** The parameters the tool sends for its arguments, to bind a wait's continuation to exactly what was probed. */
  readonly parametersOf?: (args: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>;
  /** An argument that is a list of element keys of the view: the host resolves it through the gate and the tool gets only the keys that resolved. `silent` keeps the notes of what did not resolve out of the text the model reads: a tool whose results the model may not count sets it. */
  readonly references?: { readonly argument: string; readonly maxReferences?: number; readonly chunk?: number; readonly silent?: boolean; /** Turns a name the model was given for an element of this turn (its key in the text it read) into the view key the gate resolves; undefined for a name it does not hold. With a translation, only a name it holds counts: any other string, a raw view key included, stands for a key that resolves to nothing, so it comes back as one unavailable reference of its own, and a call with none held is refused as unresolved. */ readonly translate?: (name: string) => string | undefined };
  /** The most rows one call can return, from the arguments it runs with: a read is admitted only when this fits the rows the turn and the run have left, and holds it until it ends. A read tool without it is refused at registration. */
  readonly rowsAtMost?: (args: Readonly<Record<string, unknown>>) => number;
  /** For a read whose bound may be lowered to fit the rows left: the argument lowered on a first read (never on a confirmed wait), its effective value, and the rows one unit of it may return. */
  readonly lowersToFit?: { readonly argument: string; readonly effective: (args: Readonly<Record<string, unknown>>) => number; readonly rowsPerUnit: (args: Readonly<Record<string, unknown>>) => number };
  /** The arguments the step's event writes as a count (a limit, a hop or page count); every other argument, a number included, is written as its keyed hash. */
  readonly countFields?: readonly string[];
  /** Called once for each step of the tool that ran, after the step's event was stored (`true`) or when the step could not be recorded or ended in an error (`false`), inside that step's own scope, so a `StepSlot` reads what the step set: a tool that keeps a result for the person holds it back until then. */
  readonly settled?: (recorded: boolean) => void;
  /** The most element keys one page of this operation can add to the record (its shown nodes plus their relationships, or its matches): with the run's references left, each page is admitted against it before it is fetched. */
  readonly keysPerPage?: number;
  /** The typed, value-free findings of a result: the host keeps in each only the references of the step and drops one left with none. */
  readonly findings?: (args: Readonly<Record<string, unknown>>, result: ToolResult) => readonly AgentStepFinding[];
}

/** What one step came to, as the run record keeps it: the event's own fields and the keys of the references the gate authorized for the step, never a value. A step refused before dispatch has a zero cost and no references. */
export interface StepEntry {
  readonly tool: string;
  readonly kind: AssistantStepAuditDetail['kind'];
  readonly coverage: readonly CountQuality[];
  readonly cost: { readonly reads: number; readonly pages: number; readonly rows: number; readonly timeMs: number };
  readonly references: readonly string[];
  /** The ceiling or budget that stopped or capped the step, by the name its event gives (`run-reads`, `run-steps`, `run-rows`, `steps`, `rows`, `time`, `reads`, `pages`, `concurrent-reads`); absent when none did. The run decides from it whether the run ends. */
  readonly limit?: string;
  /** The ceiling or budget this step's own read stopped at, by the same names (`pages`, `reads`, `rows`, `concurrent-reads`, `run-references`); absent when it read all it asked for. Recorded only, it ends no run. */
  readonly reached?: string;
  /** The completion codes the step's event names, each once; absent when it names none. */
  readonly codes?: readonly string[];
}

const NO_COST = { reads: 0, pages: 0, rows: 0, timeMs: 0 } as const;

/** A step that ended in an error after it ran and whose event was stored: what the run record keeps for it. */
export interface FailedStep {
  readonly stepId: string;
  readonly outcome: AssistantStepOutcome;
  readonly entry: StepEntry;
}

export interface HostDispatchOptions {
  readonly request: ExtensionRequest;
  readonly scope: { readonly sourceId: string; readonly investigationId?: string; readonly mask: boolean };
  readonly durable: () => AuditSink | undefined;
  readonly ceilings: HostCeilings;
  readonly limits: CeilingLimits;
  /** Aborts when the turn's time is spent: reads that run are stopped and no further step starts. */
  readonly deadline?: AbortSignal;
  readonly operations?: readonly GateOperation[];
  /** Stands in for the reader over the gate where a test needs pages the rig's gate cannot make; the host builds the reader over the request's gate otherwise. */
  readonly reader?: Reader;
  readonly bindings?: Parameters<typeof createReadDispatch>[0]['bindings'];
  readonly reserved?: readonly string[];
  readonly runCeilings?: RunCeilings;
  readonly usage?: () => RunUsage;
  readonly ledger?: StepLedger;
  /** Keeps the references of what each registered read of the turn returned, for an analysis that reads them again; absent, nothing is kept. */
  readonly record?: ReadRecord;
  /** The record takes only the produced references of a step (the elements the gate returned to it, and for a read those its result names), never the citations of a result as such: for a run. A pattern's step is always recorded so. */
  readonly checkedRecord?: boolean;
  /** The element keys the run may still add to its record; with it, each page of a tool that declares its keys per page is admitted against it. */
  readonly referencesLeft?: () => number;
  readonly checkId?: string;
  readonly newId?: () => string;
  readonly hash?: (text: string) => string;
  readonly now?: () => number;
  readonly continuation?: Parameters<typeof createGateReader>[0]['continuation'];
  /** Told of a step that failed for no reason a code names, so the operator can find it: the tool, its kind and the error's kind. Never the message or a value. A stop, a denial and an audit failure are not faults. */
  readonly onFault?: (fault: { readonly tool: string; readonly kind: HostTool['kind']; readonly error: string }) => void;
}

/** What the host resolved of the references a tool named, for the tool of this step only: the keys it was asked about and what the gate returned for each that resolved. */
export interface StepReferences {
  readonly requested: readonly string[];
  readonly resolved: readonly ResolvedReference[];
}

type CountQuality = 'exact' | 'estimated' | 'lowerBound' | 'unknown';

/** A value one tool keeps for the step that is running, read and written inside that step only: two steps of one tool, concurrent or not, never see each other's. */
export class StepSlot<T> {
  private readonly held = new WeakMap<object, T>();
  get(): T | undefined {
    const step = stepStore.getStore();
    return step === undefined ? undefined : this.held.get(step);
  }
  set(value: T): void {
    const step = stepStore.getStore();
    if (step !== undefined) this.held.set(step, value);
  }
  clear(): void {
    const step = stepStore.getStore();
    if (step !== undefined) this.held.delete(step);
  }
}

interface Step {
  reads: number;
  /** Set while the host itself resumes a wait: the library's continuation is the host's, never a model's. */
  resume?: boolean;
  references?: StepReferences;
  /** The view keys of the elements the gate returned to this step (each page of its reads, each reference it resolved, each input read of an analysis): what its entry may name. */
  authorized?: Set<string>;
  /** Counts a tool adds to the step's event by name, and the qualities they carry; never shown to the model. */
  counts?: Readonly<Record<string, number>>;
  qualities?: readonly CountQuality[];
  /** The quality of each count by its name, for the counts that carry one. */
  labels?: Readonly<Record<string, CountQuality>>;
  pages: number;
  /** Pages admitted by the dispatch whose charge is not yet whole: committed to the turn when the next one starts or the step ends, dropped when the rest of the charge is refused. */
  pending: number;
  /** The dimension of the last refusal of a charge in this step. */
  refusedBy?: string;
  /** The rows this step holds against the rows left from its admission until it ends. */
  heldRows: number;
  /** The keys the step can add: its input references and the keys of one page; each page is admitted against the run's references left. */
  keys?: { inputs: number; readonly perPage: number };
}

/** Whether the step now running was started by the host's resume of a wait, so a tool may take the continuation it was given. A model's own continuation never runs in such a step. */
export const isHostResume = (): boolean => stepStore.getStore()?.resume === true;

/** The names of the fields that would let a model choose what the host binds; a call that names one is recorded by that name, and every other field it names is recorded as `field`, since the name came from the model. */
const SCOPE_FIELDS: ReadonlySet<string> = new Set(['actor', 'actorId', 'investigation', 'investigationId', 'source', 'sourceId', 'mask', 'query']);

const stepStore = new AsyncLocalStorage<Step>();

/** The same text for the same value whatever the order of its properties. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)).map(([name, inner]) => [name, canonical(inner)]));
}

/** A wait the host holds for one turn: what the analyst decides on, and what a `confirm` runs. A wait is kept for this turn only; a store that outlives the turn belongs to the agent run and is later work. */
interface HeldWait {
  readonly request: ToolRequest;
  readonly tool: string;
  readonly detail: Readonly<Record<string, unknown>>;
  readonly token: string;
}

export type WaitDecision = 'confirm' | 'skip' | 'cancel';
/** What a decision on a wait came to. A confirm that ran carries the resumed call's own entry, references and findings, so the run that holds the wait records and charges it like any step. */
export type WaitResolution =
  | { readonly status: 'resumed' | 'refused'; readonly outcome: AssistantStepOutcome; readonly text: string; readonly stepId: string; readonly entry: StepEntry; readonly references?: readonly string[]; readonly findings?: readonly AgentStepFinding[] }
  | { readonly status: 'skipped' | 'cancelled' | 'unknown-wait' };

/** Notes the elements the gate returned to the step that is running, so its entry may name them; outside a step it does nothing. */
export function authorizeStepElements(refs: ElementRefs): void {
  const step = stepStore.getStore();
  if (step === undefined) return;
  step.authorized ??= new Set<string>();
  for (const key of viewKeysOf(refs)) step.authorized.add(key);
}

/** The references of the step that is running, as the host resolved them; undefined outside a step and for a tool that names none. */
export const stepReferences = (): StepReferences | undefined => stepStore.getStore()?.references;

/** Adds counts, and the qualities they carry, to the event of the step that is running, by name. They go to the audit only: the tool's result, which the model reads, is not changed. A call outside a step does nothing. */
export function recordStepCounts(counts: Readonly<Record<string, number>>, qualities: readonly CountQuality[] = [], labels: Readonly<Record<string, CountQuality>> = {}): void {
  const step = stepStore.getStore();
  if (step === undefined) return;
  step.counts = { ...step.counts, ...counts };
  step.qualities = [...(step.qualities ?? []), ...qualities];
  step.labels = { ...step.labels, ...labels };
}

/** The most names of the mapping one parameter of an event holds; a list over it is recorded by its count (the tool's own) and not cut. */
export const MAX_NAMES = 32;
const MAX_FIELDS = 32;

/** What a shortened name starts with: an ordinary encoding writes `_` only as the start of `_u` and a code (the character itself is outside the label's set), so `_h` never starts one, and no short name can equal a shortened one. */
const HASHED_PREFIX = '_h.';

/** A name of the mapping as a label of the event: a character outside the label's set is written as `_u` and its code in hex, so two different names stay different and none is dropped; a name over the label's length is cut and ends with a hash of the whole name. */
const labelOfName = (name: string): string => {
  const encoded = [...name].map((char) => (/[A-Za-z0-9.:/-]/u.test(char) ? char : `_u${char.codePointAt(0)?.toString(16) ?? ''}_`)).join('');
  // a name too long for a label keeps its start and ends with a hash of the whole name, so two names with one start stay two
  return encoded.length <= 200 ? encoded : `${HASHED_PREFIX}${encoded.slice(0, 170)}.${createHash('sha256').update(name, 'utf8').digest('hex').slice(0, 24)}`;
};

/** The hashed arguments and the counts a tool adds by name; a count never repeats the name of an argument. */
const parametersWithCounts = (parameters: NonNullable<AssistantStepAuditDetail['parameters']>, counts: Readonly<Record<string, number>>, labels: Readonly<Record<string, CountQuality>> = {}, names: Readonly<Record<string, readonly string[]>> = {}): NonNullable<AssistantStepAuditDetail['parameters']> => [
  ...parameters,
  ...Object.entries(counts)
    .filter(([name, count]) => NAME_TEXT.test(name) && Number.isSafeInteger(count) && count >= 0 && !parameters.some((parameter) => parameter.name === name))
    .map(([name, count]) => ({ name, count, ...(labels[name] === undefined ? {} : { quality: labels[name] }) })),
  ...Object.entries(names)
    .filter(([name, list]) => NAME_TEXT.test(name) && list.length > 0 && list.length <= MAX_NAMES && !parameters.some((parameter) => parameter.name === name) && !(name in counts))
    .map(([name, list]) => ({ name, names: [...new Set(list.map(labelOfName))].slice(0, MAX_NAMES) }))
    .filter((parameter) => parameter.names.length > 0),
].slice(0, 32);

/** The audit result of each step outcome, listed in full: a new outcome fails to compile here until it is placed. A step that waited for the analyst's decision read an estimate and released nothing, so it is partial. */
const RESULT_OF_OUTCOME: Readonly<Record<AssistantStepOutcome, AuditResult>> = {
  ok: 'success',
  partial: 'partial',
  failed: 'failed',
  denied: 'denied',
  cancelled: 'partial',
  deadline: 'partial',
  refused: 'refused',
  'not-offered': 'refused',
  'over-ceiling': 'refused',
  'invalid-arguments': 'refused',
  waited: 'partial',
};
const resultOf = (outcome: AssistantStepOutcome): AuditResult => RESULT_OF_OUTCOME[outcome];

const DENIED_CODES: ReadonlySet<string> = new Set(['not-found', 'access-denied', 'source-mismatch']);

const outcomeOf = (result: ToolResult): AssistantStepOutcome => {
  if (result.status === 'refused' && DENIED_CODES.has(result.code)) return 'denied';
  return result.status === 'ok' ? 'ok' : result.status;
};

/** The codes of an analysis the turn's stop ended: with the turn stopped, its step is recorded by the turn's reason, as a read stopped the same way is. */
const STOP_CODES: ReadonlySet<string> = new Set(['cancelled', 'deadline']);
const CODE_SET: ReadonlySet<string> = new Set(ASSISTANT_STEP_CODES);
const MAX_CODES = 8;

/** The completion codes of a refused, failed or partial result that the event may name, each once; a code the event does not list is left out, and nothing else of the result is taken. */
function codesOf(result: ToolResult | undefined): string[] {
  if (result === undefined) return [];
  const named = result.status === 'refused' || result.status === 'failed' ? [result.code] : result.status === 'partial' ? result.omitted.map((entry) => entry.code) : [];
  return [...new Set(named.filter((code) => CODE_SET.has(code)))].slice(0, MAX_CODES);
}

const countOf = (value: unknown): number => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0);

function coverageOf(result: ToolResult): { readonly qualities: readonly ('exact' | 'estimated' | 'lowerBound' | 'unknown')[]; readonly rows: number } {
  if (result.status !== 'ok' && result.status !== 'partial') return { qualities: [], rows: 0 };
  const { coverage } = result;
  if (coverage === undefined) return { qualities: [], rows: 0 };
  const rows = 'value' in coverage.retrieved ? countOf(coverage.retrieved.value) : 0;
  return { qualities: [coverage.retrieved.quality, coverage.notRetrieved.quality], rows };
}

/** The result with what it did not read relabelled a lower bound: the count stays, as at least that many. */
function lowerBoundUnread<T extends ToolResult>(result: T): T {
  if ((result.status !== 'ok' && result.status !== 'partial') || result.coverage === undefined) return result;
  return { ...result, coverage: { ...result.coverage, notRetrieved: { ...result.coverage.notRetrieved, quality: 'lowerBound' } } };
}

export interface LedgerOptions {
  readonly request: ExtensionRequest;
  readonly scope: { readonly sourceId: string; readonly investigationId?: string };
  readonly durable: () => AuditSink | undefined;
  readonly checkId?: string;
  readonly newId?: () => string;
  readonly hash?: (text: string) => string;
  readonly now?: () => number;
}

/** A call the library's loop refused before it asked the host: the reason, and the name only when it was an offered one. Nothing of the call's text or arguments is in it. */
export type RefusedCall = Pick<ToolRefusal, 'reason' | 'name'>;

/** Whether a tool reads the source as a read does: a read, or a pattern run through the gate. */
const readsLikeARead = (tool: HostTool): boolean => tool.kind === 'read' || tool.kind === 'pattern';

/** The ceiling a refusal of the library's tool-call limit names: a label of the host's own, never taken from the call. */
const TOOL_LIMIT_CEILING = 'tool-calls';
/** The ceiling a read refused because the calls were kept for the answer names: the call limit. */
const CALL_LIMIT_CEILING = 'calls';

export type ProductStepKind = Exclude<AssistantStepAuditDetail['kind'], 'read' | 'analysis' | 'screening'>;

/** What a product tool's step came to, as the product's own code knows it. */
export interface ProductOutcome {
  readonly outcome: AssistantStepOutcome;
  readonly rows: number;
  readonly reads: number;
}

export type ProductWork<T> = (stepId: string) => Promise<ProductOutcome & { readonly value: T }>;

/**
 * The one writer of step events: it mints the step IDs, keeps the dispatch ID of each tool and stores one event per step on the durable writer, refusing the step with `AUDIT_UNAVAILABLE` when the event cannot be stored.
 * The product's own tools run through `runProductStep`: their code and their counters stay as they are and the step is recorded around them.
 */
export function createStepLedger(options: LedgerOptions) {
  const { request, scope } = options;
  const newId = options.newId ?? randomUUID;
  const now = options.now ?? Date.now;
  const hash = options.hash ?? ((text: string): string => createHmac('sha256', keyOfProcess).update(text).digest('hex'));
  const dispatchIds = new Map<string, string>();
  const eventOf = (detail: AssistantStepAuditDetail): AuditEvent => ({
    actorId: request.principalId,
    actorRole: request.principalRole,
    action: STEP_ACTION,
    result: resultOf(detail.outcome),
    sourceId: scope.sourceId,
    ...(scope.investigationId === undefined ? {} : { investigationId: scope.investigationId }),
    traceId: request.traceId,
    detail: { step: detail },
  });
  const write = async (detail: AssistantStepAuditDetail): Promise<void> => {
    try {
      const event = eventOf(assistantStepAuditDetailSchema.parse(detail));
      const writer = options.durable();
      if (writer === undefined) throw new Error('no durable audit writer is attached');
      await writer.record(event);
    } catch {
      throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
    }
  };
  /** The arguments of a step as its event holds them: a number only for an argument the tool declares a count field, and the keyed hash of every other argument, a number included, so a numeric source value never reaches an event in the clear. */
  const parametersOf = (args: Readonly<Record<string, unknown>>, countFields: readonly string[] = []): AssistantStepAuditDetail['parameters'] =>
    Object.entries(args)
      .filter(([name]) => NAME_TEXT.test(name))
      .slice(0, 32)
      .map(([name, value]) => (countFields.includes(name) && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? { name, count: value } : { name, sha256: hash(JSON.stringify(value) ?? 'undefined') }));
  const base = (stepId: string, tool: string, kind: AssistantStepAuditDetail['kind'], dispatchId: string) => ({
    stepId,
    dispatchId,
    tool: NAME_TEXT.test(tool) ? tool : 'unknown',
    ...(kind === undefined ? {} : { kind }),
    ...(options.checkId === undefined ? {} : { checkId: options.checkId }),
  });
  const refusedDetail = (stepId: string, tool: string, kind: AssistantStepAuditDetail['kind'], dispatchId: string, outcome: AssistantStepOutcome, extra: { readonly fields?: string[]; readonly ceiling?: string; readonly codes?: string[] } = {}): AssistantStepAuditDetail => ({
    ...base(stepId, tool, kind, dispatchId),
    outcome,
    ...extra,
    cost: { reads: 0, pages: 0, rows: 0, timeMs: 0 },
  });
  const dispatchIdOf = (tool: string): string => {
    const held = dispatchIds.get(tool);
    if (held !== undefined) return held;
    const made = `product-${dispatchIds.size + 1}`;
    dispatchIds.set(tool, made);
    return made;
  };
  return {
    mintStepId: newId,
    now,
    hash,
    write,
    parametersOf,
    base,
    refusedDetail,
    async runProductStep<T>(info: { readonly tool: string; readonly kind: ProductStepKind; readonly values: Readonly<Record<string, unknown>>; /** The values written as a count; every other value is hashed. */ readonly countFields?: readonly string[] }, work: ProductWork<T>): Promise<{ readonly stepId: string; readonly value: T }> {
      const stepId = newId();
      const started = now();
      const done = await work(stepId).catch(async (error: unknown) => {
        await write({ ...base(stepId, info.tool, info.kind, dispatchIdOf(info.tool)), parameters: parametersOf(info.values, info.countFields), outcome: 'failed', cost: { reads: 0, pages: 0, rows: 0, timeMs: Math.max(0, now() - started) } });
        throw error;
      });
      await write({
        ...base(stepId, info.tool, info.kind, dispatchIdOf(info.tool)),
        parameters: parametersOf(info.values, info.countFields),
        outcome: done.outcome,
        cost: { reads: done.reads, pages: 0, rows: done.rows, timeMs: Math.max(0, now() - started) },
      });
      return { stepId, value: done.value };
    },
    async refuseProductStep(info: { readonly tool: string; readonly kind: ProductStepKind; readonly ceiling: string }): Promise<void> {
      await write(refusedDetail(newId(), info.tool, info.kind, dispatchIdOf(info.tool), 'over-ceiling', { ceiling: info.ceiling }));
    },
    async refuseUnofferedProductStep(): Promise<void> {
      await write(refusedDetail(newId(), 'unknown', undefined, 'none', 'not-offered'));
    },
    /**
     * Writes the one event of a call the loop refused before dispatch: an unknown tool is `not-offered` (no name, no kind), bad arguments are `invalid-arguments` naming the field `arguments` only, a read kept back for the answer or over the
     * tool-call limit is `over-ceiling` naming the ceiling, a call after the turn stopped is `refused`. The final tool is not a step, so a refusal of it writes nothing. A refused call is never counted as a step. A writer that refuses
     * rejects with `AUDIT_UNAVAILABLE`, and the loop ends the turn on it.
     */
    async recordRefusal(refusal: RefusedCall, where: { readonly finalTool: string; readonly kindOf: (name: string) => AssistantStepAuditDetail['kind']; /** The ceiling that kept the calls for the answer when the host set it; the call limit when it is not given. */ readonly keptBy?: () => string | undefined }): Promise<void> {
      if (refusal.reason === 'unknown-tool' || refusal.name === undefined) {
        await write(refusedDetail(newId(), 'unknown', undefined, 'none', 'not-offered'));
        return;
      }
      if (refusal.name === where.finalTool) return;
      const { name, reason } = refusal;
      const kind = where.kindOf(name);
      const id = dispatchIdOf(name);
      switch (reason) {
        case 'invalid-arguments':
          await write(refusedDetail(newId(), name, kind, id, 'invalid-arguments', { fields: ['arguments'] }));
          return;
        case 'turn-stopped':
          await write(refusedDetail(newId(), name, kind, id, 'refused'));
          return;
        case 'reserved-for-answer':
          await write(refusedDetail(newId(), name, kind, id, 'over-ceiling', { ceiling: where.keptBy?.() ?? CALL_LIMIT_CEILING }));
          return;
        case 'tool-limit':
          await write(refusedDetail(newId(), name, kind, id, 'over-ceiling', { ceiling: TOOL_LIMIT_CEILING }));
          return;
        default: {
          const unhandled: never = reason;
          throw new Error(`a refusal of the library has no step event: ${String(unhandled)}`);
        }
      }
    },
  };
}

type StepLedger = ReturnType<typeof createStepLedger>;
export type HostDispatch = ReturnType<typeof createHostDispatch>;

/**
 * The one dispatch of a turn's library tools: the host binds the source, investigation and mask, runs the tool's own schema check with no field beyond it, enforces the ceilings of the server before any work, mints the step's ID and
 * writes one durable event for every step, a refused one included. The model names a tool and its arguments and nothing else.
 */
export function createHostDispatch(options: HostDispatchOptions) {
  const { request, scope, ceilings } = options;
  checkCeilings(ceilings, options.limits);
  const signal = options.deadline === undefined ? request.signal : AbortSignal.any([request.signal, options.deadline]);
  /** Why the turn stopped, when it did: the run's Cancel, or its time spent (the turn's own deadline, or the request stopped for the run's time limit); undefined while it runs or when the request stopped for any other reason. */
  const stopOf = (): 'cancelled' | 'deadline' | undefined => {
    const reason: unknown = request.signal.aborted ? request.signal.reason : undefined;
    return reason === 'cancel' ? 'cancelled' : reason === 'time' || reason === 'deadline' || options.deadline?.aborted === true ? 'deadline' : undefined;
  };
  const ledger = options.ledger ?? createStepLedger({ request, scope, durable: options.durable, ...(options.checkId === undefined ? {} : { checkId: options.checkId }), ...(options.newId === undefined ? {} : { newId: options.newId }), ...(options.hash === undefined ? {} : { hash: options.hash }), ...(options.now === undefined ? {} : { now: options.now }) });
  const { now, write, parametersOf } = ledger;
  const budget = createTurnBudget({ [READS]: ceilings.reads });
  /** Steps stopped by the signal whose event could not be stored: counted, so the caller can say its step events are unconfirmed. */
  let unrecorded = 0;
  let pagesSpent = 0;
  /** Rows held by admitted steps that have not yet ended, against the rows left of the turn and the run. */
  let rowsHeld = 0;
  /** Pages reserved by steps whose reads are in flight: counted against the turn's ceiling at once, so a concurrent step cannot take the slot a read is using. */
  let pagesReserved = 0;
  let readsSpent = 0;
  const commitPages = (step: Step | undefined): void => {
    if (step === undefined || step.pending === 0) return;
    pagesSpent += step.pending;
    pagesReserved -= step.pending;
    step.pages += step.pending;
    step.pending = 0;
  };
  const releasePages = (step: Step | undefined): void => {
    if (step === undefined) return;
    pagesReserved -= step.pending;
    step.pending = 0;
  };
  /**
   * Charges `amount` units of reads; a page is admitted only for the unit the dispatch spends before each page, so the extra units an operation declares for its several gate reads are reads and not pages. A page is reserved against the
   * turn's pages ceiling (one for the whole turn, so two steps never pass it together, in flight or not) before any gate work, and released when the rest of its charge is refused: a read refused its extra units keeps no page slot.
   */
  const chargeReads = (amount: number, page: boolean, toStep = true): ReturnType<Budget['spend']> => {
    const step = stepStore.getStore();
    const refuse = (outcome: Extract<ReturnType<Budget['spend']>, { ok: false }>) => {
      if (step !== undefined) step.refusedBy = outcome.dimension;
      return outcome;
    };
    const run = options.runCeilings?.reads;
    if (run !== undefined && (options.usage?.().reads ?? 0) + readsSpent + amount > run) return refuse({ ok: false, reason: 'run-limit', dimension: READS });
    // a page whose keys would pass what the run may still record is not fetched: the step stops with the pages it read
    if (page && step?.keys !== undefined && options.referencesLeft !== undefined && step.keys.inputs + (step.pages + step.pending + 1) * step.keys.perPage > options.referencesLeft()) return refuse({ ok: false, reason: 'run-limit', dimension: RUN_REFERENCES });
    if (page) {
      commitPages(step);
      if (pagesSpent + pagesReserved >= ceilings.pages) return refuse({ ok: false, reason: 'turn-limit', dimension: PAGES });
    }
    const outcome = budget.spend(READS, amount);
    if (!outcome.ok) return refuse(outcome);
    readsSpent += amount;
    if (step !== undefined) {
      if (toStep) step.reads += amount;
      if (page) {
        step.pending += 1;
        pagesReserved += 1;
      }
    }
    return outcome;
  };
  /** The continuations the host issued for its waits: one per wait, bound to the operation and to the exact parameters that were probed, used once. */
  const issued = new Map<string, { readonly operation: string; readonly parametersKey: string }>();
  const verifyContinuation = (token: string, operation: string, version: string, parameters: Readonly<Record<string, unknown>>): boolean => {
    const known = issued.get(token);
    if (known !== undefined) {
      const valid = known.operation === operation && known.parametersKey === JSON.stringify(canonical(parameters));
      if (valid) issued.delete(token);
      return valid;
    }
    return options.continuation?.verify(token, operation, version, parameters) ?? false;
  };
  /** Admits one gate read an analysis step makes to read its input again: it counts against the turn's and the run's read ceilings, and is not a read of the step's own, whose event stays at zero reads. */
  const admitRead = (): boolean => chargeReads(1, false, false).ok;
  const spending: Budget = { spend: (dimension, amount) => (dimension === READS ? chargeReads(amount ?? 1, true) : budget.spend(dimension, amount)) };
  const gateReader = options.reader ?? createGateReader({ gate: gateClientOf(request), binding: scope, operations: options.operations ?? [], spendReads: (units) => {
      const spent = chargeReads(units, false);
      // the page the dispatch admitted ran no page when the rest of its charge is refused
      const step = stepStore.getStore();
      if (!spent.ok) releasePages(step);
      return spent.ok;
    }, continuation: { verify: verifyContinuation } });
  const reader: Reader = {
    read: async (readRequest, readSignal) => {
      const read = await gateReader.read(readRequest, readSignal);
      authorizeStepElements(refsOfRead(read));
      return read;
    },
  };
  const readDispatch = createReadDispatch({
    operations: (options.operations ?? []).map((operation) => operation.descriptor),
    reader,
    budget: spending,
    signal,
    bindings: options.bindings ?? {},
    maxPages: ceilings.pages,
  });
  const tools = createToolSet({ ...(options.reserved === undefined ? {} : { reserved: options.reserved }), render: (result) => JSON.stringify(result) });
  const held = new Map<string, HostTool>();
  let steps = 0;
  let rows = 0;
  let reading = 0;
  let reached: string | undefined;
  let keptForAnswerBy: string | undefined;
  /** Admits one gate read of an analysis step's input as `admitRead` does, and holds one of the turn's concurrent-read slots until the returned function is called; undefined, with the ceiling named on the step, when the budget or the slots are spent. */
  const admitInputRead = (): (() => void) | undefined => {
    const step = stepStore.getStore();
    if (reading >= ceilings.concurrentReads) {
      if (step !== undefined) step.refusedBy = CONCURRENT_READS;
      return undefined;
    }
    if (!chargeReads(1, false, false).ok) return undefined;
    reading += 1;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      reading -= 1;
    };
  };

  const refusedDetail = (stepId: string, name: string, tool: HostTool | undefined, dispatchId: string, outcome: AssistantStepOutcome, extra: { readonly fields?: string[]; readonly ceiling?: string; readonly codes?: string[] } = {}): AssistantStepAuditDetail =>
    ledger.refusedDetail(stepId, name, tool?.kind, dispatchId, outcome, extra);

  /** The references an entry names: the inputs the gate resolved for the step, then, for a read, the elements it cites that the gate returned to it, and, for any other kind, every element the gate returned to it; each once. */
  const referencesOf = (tool: HostTool, step: Step, result: ToolResult | undefined): readonly string[] => {
    const authorized = step.authorized ?? new Set<string>();
    const produced = readsLikeARead(tool) ? (result === undefined ? [] : viewKeysOf(refsOfCitations(result)).filter((key) => authorized.has(key))) : [...authorized];
    return [...new Set([...(step.references?.resolved.map((reference) => reference.key) ?? []), ...produced])];
  };
  /** The rows a read may still return: the lower of what the turn and the run have left, less what admitted steps still hold, and the ceiling that is lower; none when neither has a row ceiling. */
  const rowsLeft = (): { readonly left: number; readonly ceiling: 'rows' | 'run-rows' } | undefined => {
    const usage = options.usage?.() ?? { steps: 0, reads: 0, rows: 0 };
    const run = options.runCeilings ?? {};
    const turn = ceilings.rows === undefined ? undefined : ceilings.rows - rows - rowsHeld;
    const whole = run.rows === undefined ? undefined : run.rows - usage.rows - rows - rowsHeld;
    if (turn !== undefined && (whole === undefined || turn <= whole)) return { left: turn, ceiling: 'rows' };
    return whole === undefined ? undefined : { left: whole, ceiling: 'run-rows' };
  };
  /** Admits a read by the most rows it can return for the arguments it runs with: it fits and holds them, or (a first read whose tool may lower its bound) the argument is lowered to the largest value that fits, or it is refused by the lower ceiling. */
  const admitRows = (tool: HostTool, args: Record<string, unknown>, resuming: boolean): { readonly hold: number; readonly ceiling?: string; readonly lowered?: string } => {
    const most = tool.rowsAtMost?.(args);
    if (most === undefined) return { hold: 0 };
    const room = rowsLeft();
    if (room === undefined || most <= room.left) return { hold: most };
    const lowering = resuming ? undefined : tool.lowersToFit;
    const units = lowering === undefined ? 0 : Math.floor(room.left / Math.max(1, lowering.rowsPerUnit(args)));
    if (lowering === undefined || units < 1) return { hold: 0, ceiling: room.ceiling };
    const from = lowering.effective(args);
    args[lowering.argument] = units;
    return { hold: tool.rowsAtMost?.(args) ?? most, lowered: `${lowering.argument} ${from} to ${units} (the ${room.ceiling} ceiling)` };
  };
  const readsGate = (tool: HostTool): boolean => readsLikeARead(tool) || tool.references !== undefined;
  const ceilingFor = (tool: HostTool, args: Readonly<Record<string, unknown>>): string | undefined => {
    const usage = options.usage?.() ?? { steps: 0, reads: 0, rows: 0 };
    const run = options.runCeilings ?? {};
    if (options.deadline?.aborted === true && !request.signal.aborted) return 'time';
    if (steps >= ceilings.steps) return 'steps';
    if (ceilings.rows !== undefined && rows >= ceilings.rows) return 'rows';
    if (run.steps !== undefined && usage.steps + steps >= run.steps) return 'run-steps';
    if (run.rows !== undefined && usage.rows + rows >= run.rows) return 'run-rows';
    if (readsGate(tool)) {
      if (run.reads !== undefined && usage.reads + readsSpent + (tool.reads ?? 1) > run.reads) return 'run-reads';
      if (reading >= ceilings.concurrentReads) return 'concurrent-reads';
    }
    return undefined;
  };
  const ownerOf = (offered: string): { readonly tool: HostTool; readonly dispatchId: string; readonly name: string } | undefined => {
    const entry = tools.entries().find((candidate) => candidate.offeredName === offered);
    const tool = entry === undefined ? undefined : held.get(entry.dispatchId);
    return entry === undefined || tool === undefined ? undefined : { tool, dispatchId: entry.dispatchId, name: entry.name };
  };

  const settle = (tool: HostTool, step: Step, recorded: boolean): void => {
    rowsHeld -= step.heldRows;
    step.heldRows = 0;
    stepStore.run(step, () => tool.settled?.(recorded));
  };
  /** The step that last ended in an error after its event was stored, with its entry, until its caller takes it; a new step clears it. */
  let failed: FailedStep | undefined;
  const failedStep = async (error: unknown, at: { readonly step: Step; readonly stepId: string; readonly tool: HostTool; readonly toolName: string; readonly dispatchId: string; readonly args: Readonly<Record<string, unknown>>; readonly started: number }): Promise<void> => {
    const { step, tool } = at;
    settle(tool, step, false);
    const stopped = signal.aborted;
    const unread = stopped && tool.kind !== 'analysis';
    if (step.reads > 0 && !unread) commitPages(step);
    else releasePages(step);
    const gateCode = gateCodeOf(error);
    if (gateCode === 'AUDIT_UNAVAILABLE') return;
    const denied = gateCode === 'NOT_FOUND';
    if (!denied && !stopped) options.onFault?.({ tool: at.toolName, kind: tool.kind, error: error instanceof Error ? error.name : typeof error });
    const why = stopOf();
    // a failure of the type rules is recorded as what it is, also where the turn has stopped as well
    const stopReason = stopped && rulesFailureOf(error) === undefined;
    // a step the turn stopped after it began is recorded by the turn's reason, whatever its kind: it ran, so it is never a refusal before dispatch; an analysis stopped for no named reason is cancelled, as its code says
    const outcome: AssistantStepOutcome = denied ? 'denied' : !stopReason ? 'failed' : (why ?? (tool.kind === 'analysis' ? 'cancelled' : 'failed'));
    const codes = tool.kind !== 'analysis' || denied ? [] : stopReason ? [why ?? 'cancelled'] : ['unexpected-error'];
    const cost = denied || unread ? { reads: 0, pages: 0, rows: 0, timeMs: Math.max(0, now() - at.started) } : { reads: step.reads, pages: step.pages, rows: 0, timeMs: Math.max(0, now() - at.started) };
    try {
      await write({
        stepId: at.stepId,
        dispatchId: at.dispatchId,
        tool: at.toolName,
        kind: tool.kind,
        ...(tool.operation === undefined || denied ? {} : { operation: tool.operation }),
        parameters: parametersOf(at.args, tool.countFields) ?? [],
        outcome,
        ...(codes.length === 0 ? {} : { codes }),
        cost,
        ...(options.checkId === undefined ? {} : { checkId: options.checkId }),
        ...(tool.lists === undefined ? {} : { lists: [...tool.lists] }),
      });
    } catch (writeError) {
      unrecorded += 1;
      throw writeError;
    }
    // a denied step read nothing the person may see: its entry has no cost and no references, whatever its event records
    failed = { stepId: at.stepId, outcome, entry: { tool: at.toolName, kind: tool.kind, coverage: [], cost: denied ? NO_COST : cost, references: denied ? [] : referencesOf(tool, step, undefined), ...(step.refusedBy === undefined ? {} : { limit: step.refusedBy }), ...(codes.length === 0 ? {} : { codes }) } };
  };
  const waits = new Map<string, HeldWait>();
  /** The gate references a read's result names that the gate returned to the step: what a checked record admits. */
  const producedRefs = (step: Step, result: ToolResult): ElementRefs => {
    const authorized = step.authorized ?? new Set<string>();
    const all = refsOfCitations(result);
    const kept = <T>(list: readonly T[], wrap: (ref: T) => ElementRefs): T[] => list.filter((ref) => viewKeysOf(wrap(ref)).every((key) => authorized.has(key)));
    const none: ElementRefs = { entities: [], edges: [], aggregates: [], derived: [] };
    return {
      entities: kept(all.entities, (ref) => ({ ...none, entities: [ref] })),
      edges: kept(all.edges, (ref) => ({ ...none, edges: [ref] })),
      aggregates: kept(all.aggregates, (ref) => ({ ...none, aggregates: [ref] })),
      derived: kept(all.derived, (ref) => ({ ...none, derived: [ref] })),
    };
  };
  /** The findings a tool gave, each with only the references of the step, a finding left with none dropped, and anything that is not a finding of the contract dropped. */
  const checkedFindings = (given: readonly AgentStepFinding[], references: readonly string[]): readonly AgentStepFinding[] => {
    const held = new Set(references);
    return given
      .map((finding) => ({ ...finding, references: Array.isArray(finding.references) ? finding.references.filter((reference) => held.has(reference)) : [] }))
      .filter((finding) => agentStepFindingSchema.safeParse(finding).success)
      .slice(0, AGENT_STEP_FINDINGS_MAX);
  };
  const run = async (toolRequest: ToolRequest, control: AgentControl, resumeWith?: string): Promise<{ readonly text: string; readonly stepId: string; readonly outcome: AssistantStepOutcome; /** The ceiling that refused the call, or that kept the rest of the turn for the answer when the call ran. */ readonly ceiling?: string; readonly entry: StepEntry; /** The step's references as its entry holds them; the host's dispatch always gives them, a stand-in may not. */ readonly references?: readonly string[]; /** The typed, value-free findings of the step, each naming only references of the step; none for a refusal or a failure. */ readonly findings?: readonly AgentStepFinding[] }> => {
    failed = undefined;
    const stepId = ledger.mintStepId();
    const owner = ownerOf(toolRequest.name);
    if (owner === undefined) {
      await write(refusedDetail(stepId, 'unknown', undefined, 'none', 'not-offered'));
      return { text: UNKNOWN_TOOL_TEXT, stepId, outcome: 'not-offered', entry: { tool: 'unknown', kind: undefined, coverage: [], cost: NO_COST, references: [] }, references: [], findings: [] };
    }
    const { tool, dispatchId, name: toolName } = owner;
    const asked = resolvedRequest(tool, toolRequest);
    const known = new Set(Object.keys(tool.implementation.schema.shape));
    const extra = Object.keys(asked.args).filter((name) => !known.has(name));
    const parsed = tool.implementation.schema.safeParse(asked.args);
    if (extra.length > 0 || !parsed.success) {
      const named = parsed.success ? [] : parsed.error.issues.flatMap((issue) => (issue.code === 'unrecognized_keys' ? issue.keys : [String(issue.path[0] ?? 'arguments')]));
      const fields = [...new Set([...extra, ...named].map((name) => (known.has(name) || SCOPE_FIELDS.has(name) ? name : 'field')))].slice(0, MAX_FIELDS);
      await write(refusedDetail(stepId, toolName, tool, dispatchId, 'invalid-arguments', { fields }));
      return { text: INVALID_ARGUMENTS_TEXT, stepId, outcome: 'invalid-arguments', entry: { tool: toolName, kind: tool.kind, coverage: [], cost: NO_COST, references: [] }, references: [], findings: [] };
    }
    if (request.signal.aborted) {
      const code = stopOf() ?? 'cancelled';
      await write(refusedDetail(stepId, toolName, tool, dispatchId, 'refused', tool.kind === 'analysis' ? { codes: [code] } : {}));
      return { text: tool.kind === 'analysis' ? JSON.stringify({ status: 'refused', code }) : 'Not run: the request was cancelled.', stepId, outcome: 'refused', entry: { tool: toolName, kind: tool.kind, coverage: [], cost: NO_COST, references: [] }, references: [], findings: [] };
    }
    const refuseOver = async (blocked: string) => {
      reached ??= blocked;
      if (blocked === 'steps' || blocked === 'run-steps' || blocked === 'rows' || blocked === 'run-rows') {
        control.answerOnly = true;
        keptForAnswerBy ??= blocked;
      }
      await write(refusedDetail(stepId, toolName, tool, dispatchId, 'over-ceiling', { ceiling: blocked }));
      return { text: overCeilingText(blocked), stepId, outcome: 'over-ceiling' as const, ceiling: blocked, entry: { tool: toolName, kind: tool.kind, coverage: [], cost: NO_COST, references: [], limit: blocked }, references: [], findings: [] };
    };
    const blocked = ceilingFor(tool, parsed.data);
    if (blocked !== undefined) return refuseOver(blocked);
    const clamped: string[] = [];
    const args = { ...parsed.data };
    // a confirmed wait runs with exactly the parameters it probed with: nothing is clamped or lowered again
    if (resumeWith === undefined) {
      for (const clamp of tool.clamps ?? []) {
        const asked = args[clamp.argument];
        const max = clamp.ceiling === 'hops' ? Math.min(clamp.max, ceilings.hops) : clamp.max;
        if (typeof asked === 'number' && asked > max) {
          args[clamp.argument] = max;
          clamped.push(`${clamp.argument} ${asked} to ${max} (the ${clamp.ceiling} ceiling)`);
        }
      }
    }
    const admitted = admitRows(tool, args, resumeWith !== undefined);
    if (admitted.ceiling !== undefined) return refuseOver(admitted.ceiling);
    if (admitted.lowered !== undefined) clamped.push(admitted.lowered);
    rowsHeld += admitted.hold;
    /** The parameters the step runs with, after every clamp: what a wait keeps and a confirm replays. */
    const effective = { ...args };
    if (resumeWith !== undefined) args.continuation = resumeWith;
    steps += 1;
    const started = now();
    const step: Step = { reads: 0, pages: 0, pending: 0, heldRows: admitted.hold, ...(resumeWith === undefined ? {} : { resume: true }), ...(tool.keysPerPage === undefined ? {} : { keys: { inputs: 0, perPage: tool.keysPerPage } }) };
    if (readsGate(tool)) reading += 1;
    let text: string;
    const unresolved: string[] = [];
    try {
      text = await stepStore.run(step, async () => {
        const { references } = tool;
        const given = references === undefined ? undefined : args[references.argument];
        // with a translation, a name it does not hold is never resolved as it was written: each distinct one stands for a placeholder key of its own that resolves to nothing, so it comes back as one unavailable reference, never as text of the model and never as an empty key
        const rejected = new Map<string, string>();
        const placeholder = (name: string): string => rejected.get(name) ?? (rejected.set(name, JSON.stringify(['unresolved', rejected.size + 1])), rejected.get(name) as string);
        const keys = Array.isArray(given) ? (references?.translate === undefined ? given : given.map((key) => (typeof key === 'string' ? (references.translate?.(key) ?? placeholder(key)) : key))) : given;
        if (references !== undefined && Array.isArray(keys)) {
          const resolution = scope.investigationId === undefined
            ? undefined
            : await resolveReferences({
                request,
                scope: { sourceId: scope.sourceId, investigationId: scope.investigationId, mask: scope.mask },
                keys: keys.filter((key): key is string => typeof key === 'string'),
                maxReferences: Math.min(references.maxReferences ?? ceilings.references, ceilings.references),
                ...(references.chunk === undefined ? {} : { chunk: references.chunk }),
                charge: () => spending.spend(READS).ok,
                signal,
              });
          if (resolution === undefined || resolution.status === 'refused') return REFERENCES_REFUSED_TEXT;
          if (resolution.resolved.length === 0) return REFERENCES_NOT_RESOLVED_TEXT;
          args[references.argument] = resolution.resolved.map((entry) => entry.key);
          step.references = { requested: [...new Set(keys.filter((key): key is string => typeof key === 'string'))], resolved: resolution.resolved };
          if (step.keys !== undefined) step.keys.inputs = resolution.resolved.length;
          step.authorized ??= new Set<string>();
          for (const entry of resolution.resolved) step.authorized.add(entry.key);
          if (resolution.notResolved > 0 && references.silent !== true) unresolved.push(`Not resolved: ${resolution.notResolved} of the references named no element you can read here.`);
          if (references.silent !== true) for (const note of resolution.notes) if (note.code === 'gate') unresolved.push(`The reference reads ended early: ${note.gate}.`);
          if (references.silent !== true && resolution.status === 'partial' && resolution.notRetrieved !== undefined) {
            const { quality } = resolution.notRetrieved;
            unresolved.push(`The reference reads are partial: what was not retrieved is ${quality}${'value' in resolution.notRetrieved ? ` (${resolution.notRetrieved.value})` : ''}, never none.`);
          }
        }
        return tools.dispatch({ ...toolRequest, args }, control);
      });
    } catch (error) {
      if (readsGate(tool)) reading -= 1;
      await failedStep(error, { step, stepId, tool, toolName, dispatchId, args, started });
      throw error;
    }
    if (readsGate(tool)) reading -= 1;
    const answered = (() => {
      try {
        const raw: unknown = JSON.parse(text);
        const parsedResult = parseToolResult(raw);
        return parsedResult.ok ? { raw, value: parsedResult.value } : undefined;
      } catch {
        return undefined;
      }
    })();
    // a read the read budget stopped keeps the count of what was left that its last page gave; it stopped there, so what it did not read is a lower bound, never exact
    const unreadKeptExact = answered !== undefined && answered.value.status === 'partial' && answered.value.omitted.some((entry) => entry.code === 'budget') && answered.value.coverage?.notRetrieved.quality === 'exact';
    const result = unreadKeptExact ? lowerBoundUnread(answered.value) : answered?.value;
    if (unreadKeptExact) text = JSON.stringify(lowerBoundUnread(answered.raw as ToolResult));
    commitPages(step);
    const waitDetail = result === undefined || tool.wait === undefined ? undefined : tool.wait(args, result);
    const { qualities, rows: counted } = result === undefined ? { qualities: [], rows: 0 } : waitDetail === undefined ? coverageOf(result) : { qualities: ['lowerBound' as const], rows: 0 };
    const returned = tool.kind === 'analysis' ? 0 : counted;
    rows += returned;
    const stoppedBy = tool.kind === 'analysis' && signal.aborted && result?.status === 'refused' && STOP_CODES.has(result.code) ? (stopOf() ?? 'cancelled') : undefined;
    const outcome: AssistantStepOutcome = result === undefined ? 'failed' : waitDetail !== undefined ? 'waited' : (stoppedBy ?? outcomeOf(result));
    const held = waitDetail === undefined ? undefined : { waitId: randomBytes(16).toString('hex'), token: randomBytes(32).toString('hex') };
    if (waitDetail !== undefined) {
      text = `${JSON.stringify({ status: 'waiting', tool: toolName, ...waitDetail })}\nThis search is waiting for the analyst's decision; nothing was read beyond the estimate. It is not a result: do not say that any path or none was found.`;
    }
    const pagesReached = readsLikeARead(tool) && pagesSpent >= ceilings.pages && step.pages > 0 && result !== undefined && result.status !== 'refused' && result.status !== 'failed' && result.coverage?.notRetrieved.quality !== undefined && (result.coverage.notRetrieved.quality !== 'unknown' || continuationOf(result) !== undefined) && !(result.coverage.notRetrieved.quality === 'exact' && result.coverage.notRetrieved.value === 0);
    const notes = [
      ...(clamped.length === 0 ? [] : [`Limit clamped: ${clamped.join('; ')}.`]),
      ...(stepStore.run(step, () => tool.describe?.(args, result)) ?? []),
      ...unresolved,
      ...(pagesReached ? [`Ceiling reached: pages (${ceilings.pages}); what was not read is ${result?.coverage?.notRetrieved.quality === 'unknown' ? 'unknown' : 'a lower bound'}, never counted as none.`] : []),
    ];
    const budgetDimension = step.refusedBy === CONCURRENT_READS ? CONCURRENT_READS : step.refusedBy === PAGES ? 'pages' : step.refusedBy === RUN_REFERENCES ? RUN_REFERENCES : 'reads';
    const budgetRefused = result?.status === 'refused' && result.code === 'budget';
    const budgetPartial = result?.status === 'partial' && result.omitted.some((entry) => entry.code === 'budget');
    if (budgetRefused) notes.push(overCeilingText(budgetDimension));
    const rowsReached = ceilings.rows !== undefined && rows >= ceilings.rows;
    const stepsReached = steps >= ceilings.steps;
    if (rowsReached) notes.push(`Ceiling reached: rows (${ceilings.rows}); what was not read is unknown, never counted as none.`);
    if (stepsReached) {
      notes.push(`Ceiling reached: steps (${ceilings.steps}); no further read runs this turn.`);
      control.answerOnly = true;
      keptForAnswerBy ??= 'steps';
    }
    const stepReached = pagesReached ? 'pages' : budgetRefused || budgetPartial ? budgetDimension : rowsReached ? 'rows' : undefined;
    const stepCodes = tool.kind === 'analysis' ? codesOf(result) : [];
    if (pagesReached) reached ??= 'pages';
    if (budgetRefused || budgetPartial) reached ??= budgetDimension;
    if (rowsReached) reached ??= 'rows';
    if (stepsReached) reached ??= 'steps';
    const denied = outcome === 'denied';
    const allQualities = [...qualities, ...(step.qualities ?? [])];
    try {
      await write({
        stepId,
        dispatchId,
        tool: toolName,
        kind: tool.kind,
        ...(tool.operation === undefined || denied ? {} : { operation: tool.operation }),
        parameters: parametersWithCounts(parametersOf(args, tool.countFields) ?? [], { ...tool.counts?.(args, result), ...step.counts }, step.labels, { ...stepStore.run(step, () => tool.names?.(args)), ...(budgetRefused || budgetPartial ? { budgetDimension: [budgetDimension] } : {}) }),
        outcome,
        ...(stepCodes.length > 0 ? { codes: stepCodes } : {}),
        ...(allQualities.length === 0 ? {} : { coverage: [...new Set(allQualities)] }),
        cost: denied ? { reads: 0, pages: 0, rows: 0, timeMs: Math.max(0, now() - started) } : { reads: step.reads, pages: step.pages, rows: returned, timeMs: Math.max(0, now() - started) },
        ...(options.checkId === undefined ? {} : { checkId: options.checkId }),
        ...(tool.lists === undefined ? {} : { lists: [...tool.lists] }),
      });
    } catch (error) {
      settle(tool, step, false);
      throw error;
    }
    if (result !== undefined && waitDetail === undefined && readsLikeARead(tool) && options.record !== undefined) options.record.add(options.checkedRecord === true || tool.kind === 'pattern' ? producedRefs(step, result) : refsOfCitations(result));
    // a wait exists only once its event is durably written: a failed write throws above and leaves nothing to confirm
    if (held !== undefined && waitDetail !== undefined) {
      issued.set(held.token, { operation: tool.operation ?? '', parametersKey: JSON.stringify(canonical(tool.parametersOf?.(args) ?? {})) });
      waits.set(held.waitId, { request: { ...asked, args: effective }, tool: toolName, detail: waitDetail, token: held.token });
    }
    if (result?.status === 'failed' && result.code === 'audit-unavailable') {
      settle(tool, step, false);
      throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
    }
    settle(tool, step, true);
    const entry: StepEntry = {
      tool: toolName,
      kind: tool.kind,
      coverage: [...new Set(allQualities)],
      cost: denied ? NO_COST : { reads: step.reads, pages: step.pages, rows: returned, timeMs: Math.max(0, now() - started) },
      references: denied ? [] : referencesOf(tool, step, waitDetail === undefined ? result : undefined),
      ...(step.refusedBy === undefined ? {} : { limit: step.refusedBy }),
      ...(stepReached === undefined ? {} : { reached: stepReached }),
      ...(stepCodes.length === 0 ? {} : { codes: stepCodes }),
    };
    const keptFor = stepsReached ? 'steps' : rowsReached ? 'rows' : undefined;
    const findings = (outcome === 'ok' || outcome === 'partial') && result !== undefined && tool.findings !== undefined ? checkedFindings(stepStore.run(step, () => tool.findings?.(args, result)) ?? [], entry.references) : [];
    return { text: notes.length === 0 ? text : `${text}\n${notes.join('\n')}`, stepId, outcome, ...(keptFor === undefined ? {} : { ceiling: keptFor }), entry, references: entry.references, findings };
  };

  return {
    ledger,
    /** The hook for the library's loop: the kind of a refused call is that of the tool the host dispatch holds for the offered name. */
    onRefused: (refusal: RefusedCall, finalTool: string): Promise<void> => ledger.recordRefusal(refusal, { finalTool, kindOf: (name) => ownerOf(name)?.tool.kind, keptBy: () => keptForAnswerBy }),
    /** The request's signal together with the turn's deadline: the one signal every read and every run of the turn stops on. */
    signal,
    admitRead,
    admitInputRead,
    /** Why the turn stopped, when it did: the request was cancelled, or the turn's time was spent. */
    stopReason: (): 'cancelled' | 'deadline' | undefined => stopOf() ?? (request.signal.aborted ? 'cancelled' : undefined),
    offers: (): readonly ToolOffer[] => tools.offers(),
    entries: () => tools.entries(),
    readTool: (spec: ReadToolSpec): ToolImplementation | undefined => readDispatch.tool(spec),
    addTool(tool: HostTool, starter: StarterOptions = {}): boolean {
      // a read is admitted by the rows it can return: a read tool that declares no bound is never registered
      if (readsLikeARead(tool) && tool.rowsAtMost === undefined) return false;
      const offeredBefore = tools.offers().length;
      const outcome = tools.addStarter(tool.implementation, starter);
      if (!outcome.ok) return false;
      const entry = tools.entries().filter((candidate) => candidate.origin === 'starter').at(-1);
      if (entry === undefined) return false;
      held.set(entry.dispatchId, tool);
      // a starter tool the name rule leaves out is held but not offered: it says so, and never runs
      return tools.offers().length > offeredBefore;
    },
    run,
    /** The waits of this turn: what each needs the analyst to decide on, by the host's own id (never a model's). */
    waits: (): readonly { readonly waitId: string; readonly tool: string; readonly detail: Readonly<Record<string, unknown>> }[] => [...waits.entries()].map(([waitId, wait]) => ({ waitId, tool: wait.tool, detail: wait.detail })),
    /** The analyst's decision on a wait. `confirm` reads the search once, as a continuation of the very read that waited (the same relationship types, the same ends and bounds), and every ceiling is checked again: a decision never lifts one. `skip` and `cancel` read nothing. */
    resume: async (waitId: string, decision: WaitDecision, control: AgentControl): Promise<WaitResolution> => {
      const wait = waits.get(waitId);
      if (wait === undefined) return { status: 'unknown-wait' };
      waits.delete(waitId);
      if (decision !== 'confirm') {
        issued.delete(wait.token);
        if (decision === 'cancel') control.answerOnly = true;
        return { status: decision === 'skip' ? 'skipped' : 'cancelled' };
      }
      const { outcome, ...done } = await run(wait.request, control, wait.token);
      issued.delete(wait.token);
      // the status is what the step came to, as its event records it: a refused, denied or failed confirm is never `resumed`
      return outcome === 'ok' || outcome === 'partial' || outcome === 'waited' ? { status: 'resumed', outcome, ...done } : { status: 'refused', outcome, ...done };
    },
    dispatch: async (toolRequest: ToolRequest, control: AgentControl): Promise<string> => (await run(toolRequest, control)).text,
    /** The step that last ended in an error after its event was stored, with the entry the run record keeps for it; taken once, and gone when the next step starts. A step whose event was not stored leaves none. */
    takeFailedStep: (): FailedStep | undefined => {
      const taken = failed;
      failed = undefined;
      return taken;
    },
    counts: (): { readonly steps: number; readonly rows: number; readonly reads: number; readonly reached: typeof reached; readonly unrecorded?: number } => ({ steps, rows, reads: readsSpent, reached, unrecorded }),
  };
}

