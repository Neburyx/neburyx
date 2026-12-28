import { createOperationRegistry, parseCountLabel, parseReadResult, type OperationDescriptor, type OperationRegistry, type Reader, type ReadRequest, type ReadResult } from '@neburyx-kit/contracts';
import { MAX_READ_REFS, PACK_PATTERN_TEMPLATE_ID, SAVED_PATTERN_TEMPLATE_ID, SEARCH_GROUP_CAP, isHeavyResult, rethrowRulesFailure, type AskNarrowedSearchInput, type AskNarrowedSearchResult, type AskNarrowedSearchRun, type AskResumeInput, type AskResumeResult, type AskResumeRun, type AskRun, type AskRunInput, type AskRunResult, type ElementRefs, type SummaryReading } from '@neburyx/contracts';
import type { GateClient } from './gate-client.js';
import { outcomeOfGateCode, thrownGateCodeOf, thrownIndexReasonOf } from './gate-reader-codes.js';

type Ok = Extract<ReadResult, { status: 'ok' }>;
type Element = Ok['elements'][number];
type Coverage = Ok['coverage'];
type CountLabel = Coverage['retrieved'];
type NotRead = Extract<ReadResult, { status: 'partial' }>['notRead'];

/** The size bound of an operation, which the host declares beside its descriptor (the library descriptor has no field for it). */
export type OperationBound =
  /** One reference and no page. */
  | { readonly kind: 'single' }
  /** A page the operation takes as the parameter `parameter`: at most `max`, `fallback` when the request gives none. A search takes no limit: it is read at the product's group cap, so it is refused when that cap exceeds the checked limit; every other template must carry the limit. */
  | { readonly kind: 'page-limit'; readonly parameter: string; readonly max: number; readonly fallback: number }
  /** An element read: at most `max` references of a kind. */
  | { readonly kind: 'refs'; readonly max: number }
  /** A file query: its page is the source's `max_page`, which the gate fixes; a request cannot change it. */
  | { readonly kind: 'file-query'; readonly maxPage: number };

/** What one admitted read asks of the gate: a run, the resume of a verified cursor, a search narrowed to a group or a property, or an element read by references. */
export type GateRead = { readonly kind: 'run'; readonly input: AskRunInput; /** As for an element read: what `bind` keeps for `project` of the same call; the adapter reads none of it. */ readonly carry?: unknown } | { readonly kind: 'resume'; readonly input: AskResumeInput } | { readonly kind: 'narrowed-search'; readonly input: AskNarrowedSearchInput } | { readonly kind: 'elements'; readonly refs: ElementRefs; /** What `bind` keeps for `project` of the same call (the host's own account of what it asked); the adapter reads none of it. */ readonly carry?: unknown };

/** What the gate answered, before the host projection. */
export type GateAnswer = { readonly kind: 'run'; readonly result: AskRunResult; readonly carry?: unknown } | { readonly kind: 'elements'; readonly reading: SummaryReading; readonly carry?: unknown };

/** A page the gate answered beyond a first run: the page of a resumed cursor, or the answer of a narrowed search. */
export type GatePage = { readonly kind: 'resume'; readonly result: AskResumeResult } | { readonly kind: 'narrowed-search'; readonly result: AskNarrowedSearchResult };

/** The library form of an answer, made by the host (the product's projection is a later piece of work); the adapter names no product type. */
export interface Projected {
  readonly elements: readonly Element[];
  /** The physical relationships loaded, when the answer counts them; absent, `unknown`. Row counts of a file query go in `data`, never here. */
  readonly retrieved?: CountLabel;
  /** What `retrieved` is a count of: the input or the page; `input` when absent. */
  readonly scope?: Coverage['scope'];
  /** What was not retrieved, when the answer states it with its own label; absent, `unknown`. A first run or a page only. */
  readonly notRetrieved?: CountLabel;
  readonly data?: Ok['data'];
  /** Why the answer stopped before everything was read, when the answer itself does not say (a capped file query and retained paths are recognised without it). */
  readonly stop?: 'page' | 'timeout';
  /** Further things the answer did not read, kept beside the ones the adapter derives. */
  readonly notRead?: readonly { readonly code: string; readonly count?: CountLabel }[];
  /** An element read only: the host gives its own account of what was not available, so the adapter's separate `omitted` and `unresolved` entries are left out. */
  readonly replacesGateNotes?: boolean;
  /** A page only: the core's own signed cursor of the next page, handed back as the result's continuation; the adapter signs and reads nothing of it. */
  readonly continuation?: string;
}

export interface GateOperation {
  readonly descriptor: OperationDescriptor;
  readonly bound: OperationBound;
  /** Only the heavy-capable templates (`shared-attribute`, `linked-entities`, `shortest-paths`, a saved pattern) can continue a heavy run. */
  readonly resumable?: boolean;
  /** The most gate reads one call of the operation makes. Absent, one. More than one is charged to the turn budget before any gate call (see `spendReads`). */
  readonly maxGateReads?: number;
  /** The operation continues with the core's own cursor, which the request carries as its continuation: `bind` then receives it, and must answer a `resume` read for it and a first read without it. The cursor is verified by the core on resume (a forged, expired or differently bound one is refused there, with no source read); the adapter signs nothing. */
  readonly resumesWithCursor?: boolean;
  /** Turns checked parameters (the page limit already filled in) into one gate read; the host selects the template or intent, the request never does. `continuation` is given only to an operation that resumes with a cursor. */
  bind(parameters: Readonly<Record<string, unknown>>, continuation?: string): GateRead;
  project(answer: GateAnswer): Projected;
  /** Projects a page that is not a first run. Absent, such a page fails closed, as before. */
  projectPage?(page: GatePage): Projected;
}

export interface GateReaderOptions {
  /** The gate client of the current request: its actor, trace and signal are the request's. */
  readonly gate: GateClient;
  /** Fixed by the host for the turn; a request cannot change any of it. */
  readonly binding: { readonly sourceId: string; readonly investigationId?: string; readonly mask: boolean };
  readonly operations: readonly GateOperation[];
  /** For a continuation request: whether the token the request carries is the host's verified proof for this operation, version and parameters (the existing `verifyContinueToken`). Absent, no continuation is accepted. */
  readonly continuation?: { verify(token: string, operation: string, version: string, parameters: Readonly<Record<string, unknown>>): boolean };
  /** Charges `units` more reads to the turn's budget, before any gate call; false when the budget refuses, and the read is then refused with the code `budget`. Absent, an operation that declares more than one gate read is refused as unavailable. */
  readonly spendReads?: (units: number) => boolean;
}

export type GateReaderErrorCode = 'open-parameters' | 'raw-query-name' | 'invalid-bound';

export class GateReaderError extends Error {
  readonly code: GateReaderErrorCode;
  constructor(code: GateReaderErrorCode, operation: string) {
    super(`gate reader refused: ${code} for ${operation}`);
    this.name = 'GateReaderError';
    this.code = code;
  }
}

const RAW_QUERY_NAMES = new Set(['query', 'cypher', 'statement']);
const SCOPE_NAMES = new Set(['mask', 'investigationid']);

const refused = (code: string): ReadResult => ({ status: 'refused', code });
const outcomeResult = (outcome: { readonly status: 'refused' | 'failed'; readonly code: string }): ReadResult => ({ status: outcome.status, code: outcome.code });
const failed = (code: string): ReadResult => ({ status: 'failed', code });
const unknownCount = (scope: string): CountLabel => ({ quality: 'unknown', scope });

type Json = unknown;
const isRecord = (value: Json): value is Record<string, Json> => typeof value === 'object' && value !== null && !Array.isArray(value);

function walk(value: Json, visit: (key: string, holder: Record<string, Json>) => boolean): boolean {
  if (Array.isArray(value)) return value.every((item) => walk(item, visit));
  if (!isRecord(value)) return true;
  return Object.entries(value).every(([key, item]) => visit(key, value) && walk(item, visit));
}

const COMBINATORS = ['allOf', 'anyOf', 'oneOf'] as const;

function hasOpenObject(node: Json): boolean {
  if (!isRecord(node)) return false;
  const delegates = node.$ref !== undefined || COMBINATORS.some((key) => node[key] !== undefined);
  const mayBeObject = (node.type === undefined || node.type === 'object') && node.enum === undefined && node.const === undefined;
  if (mayBeObject && !delegates && node.additionalProperties !== false) return true;
  const inner = [...Object.values(isRecord(node.properties) ? node.properties : {}), ...Object.values(isRecord(node.$defs) ? node.$defs : {}), node.items, ...COMBINATORS.flatMap((key) => (Array.isArray(node[key]) ? node[key] : []))];
  return inner.some(hasOpenObject);
}

/** The templates that answer one element; every other template can answer many. */
const SINGLE_TEMPLATES: ReadonlySet<string> = new Set(['entity', 'degree-preview', 'derived-edge-support']);
/** The templates whose heavy run the runner continues on `continue`. */
const RESUMABLE_TEMPLATES: ReadonlySet<string> = new Set(['shared-attribute', 'linked-entities', 'shortest-paths', SAVED_PATTERN_TEMPLATE_ID, PACK_PATTERN_TEMPLATE_ID]);
/** The code of a narrowed search that was read but has no projection yet. */
export const NARROWED_SEARCH_NOT_PROJECTED = 'narrowed-search-not-projected';
/** The code of a resumed page that was read but has no projection yet. */
export const RESUME_NOT_PROJECTED = 'resume-not-projected';
const MAX_DEADLINE_MS = 2 ** 31 - 1;

/** Whether what `bind` produced is the kind of read the operation declared its bound for. */
function matchesBound(bound: OperationBound, read: GateRead): boolean {
  if (bound.kind === 'refs') return read.kind === 'elements';
  if (read.kind === 'resume' || read.kind === 'narrowed-search') return bound.kind === 'page-limit';
  if (read.kind !== 'run') return false;
  const isFileQuery = 'fileQuery' in read.input;
  if (bound.kind === 'file-query') return isFileQuery;
  if (isFileQuery) return false;
  return bound.kind === 'single' ? SINGLE_TEMPLATES.has(read.input.templateId) : !SINGLE_TEMPLATES.has(read.input.templateId);
}

function checkBoundShape(name: string, bound: OperationBound): void {
  const whole = (value: number): boolean => Number.isSafeInteger(value) && value >= 1;
  const sound = bound.kind === 'single' || (bound.kind === 'page-limit' && bound.parameter !== '' && whole(bound.max) && whole(bound.fallback) && bound.fallback <= bound.max) || (bound.kind === 'refs' && whole(bound.max) && bound.max <= MAX_READ_REFS) || (bound.kind === 'file-query' && whole(bound.maxPage));
  if (!sound) throw new GateReaderError('invalid-bound', name);
}

const countOf = (count: SummaryReading['notRetrieved']): CountLabel => {
  const scope = 'not-retrieved';
  if (count.quality === 'unknown' || count.value === undefined) return unknownCount(scope);
  if (count.quality === 'estimated') {
    const dated = { quality: 'estimated', value: count.value, scope, ...(count.observedAt === undefined ? {} : { observedAt: count.observedAt }) };
    const parsed = parseCountLabel(dated);
    return parsed.ok ? parsed.value : { quality: 'estimated', value: count.value, scope };
  }
  return { quality: count.quality, value: count.value, scope };
};

const HEAVY_CODE = 'heavy';
const CONTINUE_LIMIT_CODE = 'continue-limit';

/** What a heavy stop tells the host, as the gate gave it: the estimate it read (a lower bound at the threshold) as the count of the `heavy` omission, and the size a continue would read as the count of `continue-limit`. A figure the library does not accept is left out, never made up. */
function heavyNotes(result: unknown): NotRead {
  if (!isRecord(result)) return [{ code: HEAVY_CODE }];
  const estimate = parseCountLabel(result.estimate);
  const limit = typeof result.continueLimit === 'number' && Number.isSafeInteger(result.continueLimit) && result.continueLimit >= 1 ? result.continueLimit : undefined;
  return [
    { code: HEAVY_CODE, ...(estimate.ok ? { count: estimate.value } : {}) },
    ...(limit === undefined ? [] : [{ code: CONTINUE_LIMIT_CODE, count: { quality: 'exact' as const, value: limit, scope: 'page' } }]),
  ] as NotRead;
}

/** The threshold the source judged the search heavy at, beside the omissions. */
function heavyData(result: unknown): { readonly data?: Ok['data'] } {
  return isRecord(result) && typeof result.threshold === 'number' && Number.isSafeInteger(result.threshold) ? { data: { threshold: result.threshold } as Ok['data'] } : {};
}


type FileQueryAnswer = { readonly count: unknown; readonly notices: readonly { readonly code: string }[] };
const isFileQueryAnswer = (result: unknown): result is FileQueryAnswer => isRecord(result) && 'count' in result && Array.isArray(result.notices);

/** What the answer itself says of where it stopped and of what it counted, whatever the host projection adds: a file query cut at the page of the source carries its row count and notices, and a path search that ran out of time says so. */
function knownOutcomeOf(result: AskRunResult): { readonly stop?: 'page' | 'timeout'; readonly data?: Record<string, unknown> } {
  const answer: unknown = result.result;
  if (result.templateId === 'file-query' && isFileQueryAnswer(answer)) return { ...(answer.notices.some((notice) => notice.code === 'readBounded') ? { stop: 'page' as const } : {}), data: { count: answer.count, notices: answer.notices } };
  if (result.templateId === 'expand' && isRecord(answer) && Array.isArray(answer.pages) && answer.pages.some((page) => isRecord(page) && page.hasMore === true)) return { stop: 'page' };
  if (result.templateId === 'shortest-paths' && isRecord(answer) && answer.partial === true) return { stop: 'timeout' };
  if (result.templateId === 'shortest-paths' && isRecord(answer) && answer.capReached === true) return { stop: 'page' };
  return {};
}

/**
 * The library `Reader` over the gate of the core: every admitted read is one existing source-read capability call of the `GateClient` of the request (the runner, or an element read), after the checks that the
 * caller may read the source and the investigation. The registered operation, its typed parameters, its size bound, the source, the investigation and the mask are checked or fixed before that call; a request
 * that fails any of them makes no source call. The adapter has no meter of its own: it is charged by the typed dispatch above it.
 *
 * Cancellation: the adapter rejects when the signal aborts, or when the call's deadline passes (it rejects with the signal's reason for both), and makes no call after that. The signal it builds (the caller's, and the
 * deadline's timer when there is one, started before the access checks) goes to every read that has a gate call: an element read gets it, and a run, a resumed page and a narrowed search pass it to the runner as the call's
 * `signal`, so the read stops on the source when either fires, is audited there as a cancelled read, and its result, if one still arrives, is never handed back or used. No `deadlineMs` is sent to the runner; the
 * deadline is the adapter's own.
 */
export function createGateReader(options: GateReaderOptions): Reader {
  const { gate, binding } = options;
  const byName = new Map<string, GateOperation[]>();
  for (const operation of options.operations) {
    const name = operation.descriptor.name;
    const schema: Json = operation.descriptor.parameters;
    if (!isRecord(schema) || hasOpenObject(schema)) throw new GateReaderError('open-parameters', name);
    if (!walk(schema, (key) => !RAW_QUERY_NAMES.has(key.toLowerCase()))) throw new GateReaderError('raw-query-name', name);
    checkBoundShape(name, operation.bound);
    if (operation.maxGateReads !== undefined && !(Number.isSafeInteger(operation.maxGateReads) && operation.maxGateReads >= 1 && operation.maxGateReads <= 25)) throw new GateReaderError('invalid-bound', name);
    byName.set(name, [...(byName.get(name) ?? []), operation]);
  }
  const registry: OperationRegistry = createOperationRegistry(options.operations.map((operation) => operation.descriptor));

  const operationOf = (request: ReadRequest): GateOperation | undefined => {
    const versions = byName.get(request.operation) ?? [];
    return request.version === undefined ? versions[0] : versions.find((operation) => operation.descriptor.version === request.version);
  };

  const raceAbort = async <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => {
    if (signal.aborted) {
      work.catch(() => undefined);
      throw signal.reason;
    }
    let onAbort: () => void = () => undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([work, aborted]);
    } finally {
      signal.removeEventListener('abort', onAbort);
      work.catch(() => undefined);
    }
  };

  const outcomeOfThrown = (error: unknown, signal: AbortSignal): ReadResult => {
    if (signal.aborted) throw signal.reason;
    const code = thrownGateCodeOf(error);
    return code === undefined ? failed('unavailable') : outcomeResult(outcomeOfGateCode(code, thrownIndexReasonOf(error)));
  };

  const sizeRefusal = (operation: GateOperation, request: ReadRequest, parameters: Record<string, unknown>): { readonly parameters: Record<string, unknown> } | ReadResult => {
    const { bound } = operation;
    const asked = request.limits?.pageSize;
    if (bound.kind === 'single') return asked !== undefined && asked > 1 ? refused('over-bound') : { parameters };
    if (bound.kind === 'file-query') return asked !== undefined && asked !== bound.maxPage ? refused('over-bound') : { parameters };
    if (bound.kind === 'refs') return asked !== undefined && asked > bound.max ? refused('over-bound') : { parameters };
    const given = parameters[bound.parameter];
    if (asked !== undefined && asked > bound.max) return refused('over-bound');
    if (given !== undefined && (typeof given !== 'number' || !Number.isSafeInteger(given) || given < 1 || given > bound.max)) return refused('over-bound');
    if (given !== undefined && asked !== undefined && given !== asked) return refused('over-bound');
    return { parameters: { ...parameters, [bound.parameter]: given ?? asked ?? bound.fallback } };
  };

  const refsWithinBound = (operation: GateOperation, read: GateRead, asked: number | undefined): boolean => {
    if (operation.bound.kind !== 'refs' || read.kind !== 'elements') return true;
    const limit = Math.min(operation.bound.max, asked ?? operation.bound.max);
    return [read.refs.entities, read.refs.edges, read.refs.aggregates, read.refs.derived].every((list) => list.length <= limit);
  };

  /** The limit the runner will consume is the one `bind` put in the input, not the one that was checked: it must be present and not exceed the checked one. The one template with no limit, search, is read at the product's group cap, which must not exceed the checked limit. */
  const runLimitWithinBound = (operation: GateOperation, read: GateRead, parameters: Record<string, unknown>): boolean => {
    const { bound } = operation;
    // a narrowed search takes no limit, as a search does: it is read at the product's group cap, which must not exceed the checked limit
    if (bound.kind === 'page-limit' && read.kind === 'narrowed-search') return typeof parameters[bound.parameter] === 'number' && SEARCH_GROUP_CAP <= (parameters[bound.parameter] as number);
    if (bound.kind !== 'page-limit' || read.kind === 'elements' || !('templateId' in read.input)) return true;
    const dispatched = (read.input.params as Record<string, unknown> | undefined)?.limit;
    const checked = parameters[bound.parameter];
    if (dispatched === undefined) return read.input.templateId === 'search' && typeof checked === 'number' && SEARCH_GROUP_CAP <= checked;
    return typeof dispatched === 'number' && typeof checked === 'number' && Number.isSafeInteger(dispatched) && dispatched >= 1 && dispatched <= checked;
  };

  const attemptOf = (operation: GateOperation, read: GateRead, continuing: boolean, signal: AbortSignal): (() => Promise<ReadResult>) | undefined => {
    if (read.kind === 'run') {
      const { runner } = gate;
      if (runner === undefined) return undefined;
      return async () => {
        const answered = await raceAbort(runner({ sourceId: binding.sourceId, mask: binding.mask }).run(read.input, continuing ? { signal, continue: true } : { signal }), signal);
        if (signal.aborted) throw signal.reason;
        return resultOfRun(operation, answered, read.carry);
      };
    }
    if (read.kind === 'resume') {
      const { runner } = gate;
      if (runner === undefined) return undefined;
      return async () => {
        const { resume } = runner({ sourceId: binding.sourceId, mask: binding.mask });
        if (resume === undefined) return refused('unavailable');
        const answered = await raceAbort(resume(read.input, { signal }), signal);
        if (signal.aborted) throw signal.reason;
        return resultOfResume(operation, answered);
      };
    }
    if (read.kind === 'narrowed-search') {
      const { runner } = gate;
      if (runner === undefined) return undefined;
      return async () => {
        const { searchNarrowed } = runner({ sourceId: binding.sourceId, mask: binding.mask });
        if (searchNarrowed === undefined) return refused('unavailable');
        const answered = await raceAbort(searchNarrowed(read.input, { signal }), signal);
        if (signal.aborted) throw signal.reason;
        return resultOfNarrowedSearch(operation, answered);
      };
    }
    const { investigationId } = binding;
    const { readElements, readSourceElements } = gate;
    if (investigationId !== undefined ? readElements === undefined : readSourceElements === undefined) return undefined;
    return async () => {
      const pending = investigationId !== undefined && readElements !== undefined ? readElements({ investigationId, sourceId: binding.sourceId, mask: binding.mask, signal }, read.refs) : (readSourceElements as NonNullable<typeof readSourceElements>)({ sourceId: binding.sourceId, mask: binding.mask, signal }, read.refs);
      const reading = await raceAbort(pending, signal);
      if (signal.aborted) throw signal.reason;
      return resultOfElements(operation, reading, read.carry);
    };
  };

  const finish = (result: ReadResult): ReadResult => {
    const parsed = parseReadResult(result);
    return parsed.ok ? parsed.value : failed('invalid-projection');
  };

  const coverageOf = (retrieved: CountLabel | undefined, notRetrieved: CountLabel, uncounted: number, scope: Coverage['scope'] = 'input'): Coverage => ({ scope, retrieved: retrieved ?? unknownCount(scope), notRetrieved, uncounted });

  const resultOfRun = (operation: GateOperation, run: AskRun, carry?: unknown): ReadResult => {
    if (run.status === 'refused') return outcomeResult(outcomeOfGateCode(run.refusal.code, 'reason' in run.refusal ? run.refusal.reason : undefined));
    const empty = coverageOf(undefined, unknownCount('not-retrieved'), 0);
    if (isHeavyResult(run.result)) return finish({ status: 'partial', elements: [], coverage: empty, notRead: heavyNotes(run.result.result), ...heavyData(run.result.result) });
    const projected = operation.project({ kind: 'run', result: run.result, ...(carry === undefined ? {} : { carry }) });
    const coverage = coverageOf(projected.retrieved, projected.notRetrieved ?? unknownCount('not-retrieved'), 0, projected.scope);
    const known = knownOutcomeOf(run.result);
    const merged = { ...projected.data, ...known.data };
    const data = Object.keys(merged).length === 0 ? {} : { data: merged as Ok['data'] };
    const stop = known.stop ?? projected.stop;
    const notRead = [...(stop === undefined ? [] : [{ code: stop }]), ...(projected.notRead ?? [])];
    const next = projected.continuation === undefined ? {} : { continuation: projected.continuation };
    if (notRead.length > 0) return finish({ status: 'partial', elements: [...projected.elements], coverage, notRead: notRead as NotRead, ...next, ...data });
    return finish({ status: 'ok', elements: [...projected.elements], coverage, ...next, ...data });
  };

  /** A narrowed search is refused by the gate as any read is; an answer that was read is projected by the operation (`projectPage`), and an operation with none fails closed with a fixed code and nothing of it is handed back. */
  const resultOfNarrowedSearch = (operation: GateOperation, run: AskNarrowedSearchRun): ReadResult => {
    if (run.status === 'refused') return outcomeResult(outcomeOfGateCode(run.refusal.code, 'reason' in run.refusal ? run.refusal.reason : undefined));
    if (operation.projectPage === undefined) return failed(NARROWED_SEARCH_NOT_PROJECTED);
    return resultOfPage(operation.projectPage({ kind: 'narrowed-search', result: run.result }));
  };

  /** A resumed page is refused by the gate as any read is; a page that was read is projected by the operation (`projectPage`), and an operation with none fails closed with a fixed code and nothing of the page is handed back. */
  const resultOfResume = (operation: GateOperation, run: AskResumeRun): ReadResult => {
    if (run.status === 'refused') return outcomeResult(outcomeOfGateCode(run.refusal.code, 'reason' in run.refusal ? run.refusal.reason : undefined));
    if (operation.projectPage === undefined) return failed(RESUME_NOT_PROJECTED);
    return resultOfPage(operation.projectPage({ kind: 'resume', result: run.result }));
  };

  /** A projected page: its count labels are the host's (never invented here); a page that stopped on the page cap says so, and carries the core's cursor when there is one. */
  const resultOfPage = (projected: Projected): ReadResult => {
    const coverage = coverageOf(projected.retrieved, projected.notRetrieved ?? unknownCount('not-retrieved'), 0, projected.scope);
    const notRead = [...(projected.notRead ?? []), ...(projected.stop === undefined ? [] : [{ code: projected.stop }])];
    const data = projected.data === undefined ? {} : { data: projected.data };
    const next = projected.continuation === undefined ? {} : { continuation: projected.continuation };
    if (notRead.length > 0) return finish({ status: 'partial', elements: [...projected.elements], coverage, notRead: notRead as NotRead, ...next, ...data });
    return finish({ status: 'ok', elements: [...projected.elements], coverage, ...next, ...data });
  };

  const resultOfElements = (operation: GateOperation, reading: SummaryReading, carry: unknown): ReadResult => {
    const projected = operation.project({ kind: 'elements', reading, ...(carry === undefined ? {} : { carry }) });
    const coverage = coverageOf(projected.retrieved, countOf(reading.notRetrieved), reading.uncounted, projected.scope);
    const notRead: { code: string; count?: CountLabel }[] = [];
    if (projected.replacesGateNotes !== true) {
      if (reading.omitted) notRead.push({ code: 'omitted' });
      if (reading.unresolved > 0) notRead.push({ code: 'unresolved', count: { quality: 'exact', value: reading.unresolved, scope: 'input' } });
    }
    notRead.push(...(projected.notRead ?? []));
    if (projected.stop !== undefined) notRead.push({ code: projected.stop });
    const data = projected.data === undefined ? {} : { data: projected.data };
    if (notRead.length > 0) return finish({ status: 'partial', elements: [...projected.elements], coverage, notRead: notRead as NotRead, ...data });
    return finish({ status: 'ok', elements: [...projected.elements], coverage, ...data });
  };

  return {
    async read(input, outer) {
      if (outer.aborted) throw outer.reason;
      const checked = registry.check(input);
      if (!checked.ok) return refused(checked.code);
      const { request } = checked;
      const operation = operationOf(request);
      if (operation === undefined) return refused('unregistered-operation');
      const given: Json = request.parameters;
      if (!walk(given, (key) => !RAW_QUERY_NAMES.has(key.toLowerCase()))) return refused('raw-query-field');
      if (!walk(given, (key, holder) => !SCOPE_NAMES.has(key.toLowerCase()) && (key !== 'sourceId' || holder[key] === binding.sourceId))) return refused('scope-override');
      const sized = sizeRefusal(operation, request, request.parameters);
      if ('status' in sized) return sized;
      const { continuation } = request;
      const cursor = operation.resumesWithCursor === true;
      const read = operation.bind(sized.parameters, cursor ? continuation : undefined);
      if (!matchesBound(operation.bound, read)) return refused('bound-mismatch');
      if (!refsWithinBound(operation, read, request.limits?.pageSize) || !runLimitWithinBound(operation, read, sized.parameters)) return refused('over-bound');
      const continuing = continuation !== undefined;
      if (cursor ? continuing !== (read.kind === 'resume') : continuing && !(operation.resumable === true && read.kind === 'run' && 'templateId' in read.input && RESUMABLE_TEMPLATES.has(read.input.templateId) && options.continuation?.verify(continuation, request.operation, operation.descriptor.version, sized.parameters) === true)) return refused('continuation-refused');

      const deadline = request.limits?.deadlineMs;
      if (deadline !== undefined && deadline > MAX_DEADLINE_MS) return refused('over-bound');
      const signal = deadline === undefined ? outer : AbortSignal.any([outer, AbortSignal.timeout(deadline)]);
      const attempt = attemptOf(operation, read, continuing && !cursor, signal);
      if (attempt === undefined || gate.sourceReadable === undefined || (binding.investigationId !== undefined && gate.investigationReadable === undefined)) return refused('unavailable');
      const declared = operation.maxGateReads ?? 1;
      if (declared > 1) {
        if (options.spendReads === undefined) return refused('unavailable');
        if (!options.spendReads(declared - 1)) return refused('budget');
      }

      try {
        await raceAbort(gate.sourceReadable(binding.sourceId), signal);
        if (signal.aborted) throw signal.reason;
        if (binding.investigationId !== undefined && gate.investigationReadable !== undefined) await raceAbort(gate.investigationReadable(binding.investigationId, binding.sourceId), signal);
        if (signal.aborted) throw signal.reason;
        return await attempt();
      } catch (error) {
        rethrowRulesFailure(error);
        return outcomeOfThrown(error, signal);
      }
    },
  };
}
