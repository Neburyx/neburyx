import { checkedAuditSink } from '@neburyx/contracts/testing';
import { ExtensionRefusal, agentCheckedListResponseSchema, entityViewKey, type AgentCheckedListResponse, type AuditEvent, type AgentRunEntry, type ElementRefs, type ExtensionRequest, type PackPatternList, type StoredElements, type SummaryReading } from '@neburyx/contracts';
import { viewKeysOf } from '@neburyx/ee-assistant-agent';
import { createAgentRunCheckedListRoute } from './checked-list.js';
import type { RunEvents } from './audit-reader.js';
import { createRunListBindings } from './record.js';
import { DEFAULT_RUN_LIMITS, EMPTY_USAGE, type RunRow, type SummaryEntry } from './model.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';

/** The fixtures of the checked list's suites: a finished run of the feature's first proof, two packs' pattern lists and the route over the in-memory store. */
export const PERSON = '0192f000-0000-7000-8000-000000000001';
export const OTHER = '0192f000-0000-7000-8000-000000000002';
export const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
export const ELSEWHERE = '0192f000-0000-7000-8000-0000000000a2';
export const RUN = '0192f000-0000-7000-8000-0000000000c1';
export const UNKNOWN = '0192f000-0000-7000-8000-0000000000c9';
export const SOURCE = 'src-1';
export const PLAN = 'plan.1';
export const LIST = 'list.1';

export const key = (id: string): string => entityViewKey({ sourceId: SOURCE, entityType: 'Item', stableId: id });

export const call = (stepId: string, stepKey: string, outcome: AgentRunEntry['outcome'] = 'ok', over: Partial<AgentRunEntry> = {}): AgentRunEntry => ({
  stepId,
  stepKey,
  tool: 'a_tool',
  kind: 'read',
  outcome,
  coverage: outcome === 'ok' || outcome === 'partial' ? ['exact'] : [],
  cost: { reads: 1, pages: 1, rows: 1, timeMs: 3 },
  references: outcome === 'ok' || outcome === 'partial' ? [key(stepId)] : [],
  ...over,
});

export const step = (stepKey: string, state: SummaryEntry['state'], outcomes?: SummaryEntry['outcomes'], producesLeads = false): SummaryEntry => ({ key: stepKey, producesLeads, state, ...(outcomes === undefined ? {} : { outcomes }) });

/** The fixture run of the feature's first proof: one check completed, one partial page, one failed analysis the plan went past, one skipped step and one tool whose roles are unmapped. It started with the type the rigs hide already hidden. */
export function finishedRun(over: Partial<RunRow> = {}): RunRow {
  return {
    id: RUN,
    userId: PERSON,
    investigationId: INVESTIGATION,
    sourceId: SOURCE,
    mask: false,
    policyVersion: 'p1',
    mappingVersion: 'm1',
    patternListVersion: LIST,
    planVersion: PLAN,
    hiddenTypes: { entityTypes: ['Vault'], relationshipTypes: [] },
    state: 'finished',
    cause: undefined,
    closing: undefined,
    limits: DEFAULT_RUN_LIMITS,
    usage: { ...EMPTY_USAGE, reads: 9, steps: 6, completedCalls: 4 },
    released: true,
    startedAtMs: 1_000_000,
    deadlineAtMs: 1_060_000,
    endedAtMs: 1_010_000,
    expiresAtMs: 1_000_000 + 24 * 3_600_000,
    ownerId: 'owner-1',
    leaseUntilMs: 0,
    cancelRequested: false,
    waitStartedAtMs: undefined,
    waitExpiresAtMs: undefined,
    waitedMs: 0,
    waitDecision: undefined,
    wait: undefined,
    summary: [
      step('read-selection', 'done'),
      step('widen', 'partial'),
      step('run-patterns', 'done', [{ code: 'pattern-called', position: 0, stepId: 'step-4' }]),
      step('find-cycles', 'failed'),
      step('rank-and-group', 'done', undefined, true),
      step('flow-summary', 'not run', [{ code: 'over-allowance' }]),
      step('shared-identifiers', 'not run', [{ code: 'not-mapped' }]),
    ],
    entries: [call('step-1', 'read-selection'), call('step-2', 'widen'), call('step-3', 'widen', 'partial'), call('step-4', 'run-patterns', 'ok', { kind: 'pattern', tool: 'pack_pattern_0' }), call('step-5', 'find-cycles', 'failed', { kind: 'analysis' }), call('step-6', 'rank-and-group', 'ok', { kind: 'analysis' })],
    leads: [],
    recordCleared: false,
    closeLogged: true,
    expiryLogged: false,
    ...over,
  };
}

export const PACK_A: PackPatternList = { version: LIST, patterns: [{ id: 'p0', label: 'First pattern of pack A', anchorType: 'Item', form: { kind: 'preset', template: 'shared-attribute', parameters: {} } }] };
export const PACK_B: PackPatternList = { version: LIST, patterns: [{ id: 'q0', label: 'Ring of parcels', anchorType: 'Parcel', form: { kind: 'preset', template: 'shared-attribute', parameters: {} } }] };

export const storeWith = (...rows: RunRow[]): MemoryAgentRunStore => {
  const store = createMemoryAgentRunStore(1_020_000);
  for (const each of rows) store.rows.set(each.id, each);
  return store;
};

/** How the person stands on the source now, for the members a host gives a route about their access. */
export interface AccessOptions {
  /** The mapping version of the source now; the run was made under `m1`. */
  readonly mappingNow?: string;
  /** Whether the person holds the grant of the source; they do when absent. */
  readonly granted?: boolean;
  /** Whether a type of the source is hidden from the person. */
  readonly restricted?: boolean;
  /** Whether the source was removed or re-pointed since. */
  readonly sourceChanged?: boolean;
  /** What the check of stored copies rejects with, once it has something to check. */
  readonly checkFailure?: unknown;
}

const HIDDEN = { entityTypes: ['Vault'], relationshipTypes: [], names: ['Vault'], shown: { entityTypes: ['Item'], relationshipTypes: [], derivedRules: [] } };

/** The grant, the hidden types and the check of stored copies as a host answers them: with a type hidden, a copy that holds a key of `hidden` does not come back. `checks` keeps what each check was asked to read. */
export function accessOf(options: AccessOptions & { readonly hidden?: ReadonlySet<string> }, checks: (readonly StoredElements[])[] = []): Pick<ExtensionRequest, 'sourceGranted' | 'hiddenTypes' | 'checkStored' | 'mappingVersion'> {
  const gone = ({ entities, relationships }: StoredElements): boolean => viewKeysOf({ entities: [...entities], edges: relationships.filter((ref) => 'stableId' in ref), aggregates: [], derived: [] }).some((each) => options.hidden?.has(each));
  return {
    sourceGranted: async () => options.granted !== false,
    hiddenTypes: () => (options.restricted === true ? HIDDEN : undefined),
    mappingVersion: () => options.mappingNow ?? 'm1',
    checkStored: async (_scope, copies) => {
      if (options.sourceChanged === true) return { restricted: false, sourceChanged: true, copies: copies.map(() => 'unchecked') };
      if (copies.length === 0) return { restricted: false, sourceChanged: false, copies: [] };
      checks.push(copies);
      if (options.checkFailure !== undefined) throw options.checkFailure;
      if (options.restricted !== true) return { restricted: false, sourceChanged: false, copies: copies.map(() => 'checked') };
      return { restricted: true, sourceChanged: false, copies: copies.map((copy) => (gone(copy) ? 'unchecked' : 'checked')) };
    },
  };
}

export interface RigOptions extends AccessOptions {
  readonly principalId?: string;
  readonly investigationId?: string;
  readonly patterns?: PackPatternList;
  /** Whether the policy masks the reader. */
  readonly policyMasks?: boolean;
  /** The scope now, over the run's own: a changed policy, mapping, mask, pattern list or source. */
  readonly scope?: Partial<{ policyVersion: string; mappingVersion: string; patternListVersion: string; sourceId: string; mask: boolean }>;
  /** How the scope resolves when it does not answer `ok`; `throws` when the resolution fails outright. */
  /** `fault` is a check that could not be made: the policy could not answer. */
  readonly resolution?: 'not-available' | 'closed' | 'throws' | 'fault';
  /** The plan version the server runs now. */
  readonly planVersion?: string;
  /** The keys the gate no longer returns. */
  readonly hidden?: ReadonlySet<string>;
  /** What the gate's read throws. */
  readonly failure?: Error;
  /** The run's audit events the list reads for a run whose record was not kept; `fails` when the read fails, `none` with no reader at all. */
  readonly events?: RunEvents | 'fails' | 'none';
  /** What the durable audit writer rejects with; absent, it takes every event. */
  readonly auditFailure?: Error;
  /** Whether the person may still read the source; they may when absent, and `unknown` is a check that cannot answer. */
  readonly readable?: boolean | 'unknown';
  /** Whether the person may read the source without the mask; absent, the host cannot say. */
  readonly mayReveal?: boolean | 'unknown';
  /** The queued audit writer rejects every event. */
  readonly queueFails?: boolean;
}

const EMPTY_REFS: ElementRefs = { entities: [], edges: [], aggregates: [], derived: [] };

/** The keys of a reading: one per element. */
const keysOf = (refs: ElementRefs): string[] => viewKeysOf(refs);

export function rig(store: MemoryAgentRunStore, options: RigOptions = {}) {
  const reads = { gate: 0, model: 0, keys: 0 };
  const bindingsOf = createRunListBindings({
    planVersion: options.planVersion ?? PLAN,
    resolveScope: async () => {
      if (options.resolution === 'throws') throw new Error('the scope could not be resolved');
      if (options.resolution === 'fault') throw Object.assign(new Error('no decision could be made'), { code: 'INTERNAL_ERROR' });
      if (options.resolution !== undefined) return { status: options.resolution };
      return { status: 'ok', scope: { policyVersion: 'p1', mappingVersion: 'm1', patternListVersion: LIST, sourceId: SOURCE, mask: false, ...options.scope } };
    },
  });
  const eventReads: { runId: string; max: number }[] = [];
  const runEvents = async (runId: string, max: number): Promise<RunEvents> => {
    eventReads.push({ runId, max });
    if (options.events === 'fails') throw new Error('the audit could not be read');
    return options.events === undefined || options.events === 'none' ? { started: undefined, closed: undefined, steps: [], duplicateSteps: 0 } : options.events;
  };
  const delivered: AuditEvent[] = [];
  const durable = () => checkedAuditSink({ record: async (event: AuditEvent) => (options.auditFailure === undefined ? void delivered.push(event) : Promise.reject(options.auditFailure)) });
  const queued: AuditEvent[] = [];
  const audit = checkedAuditSink({ record: async (event: AuditEvent) => (options.queueFails === true ? Promise.reject(new Error('down')) : void queued.push(event)) });
  const route = createAgentRunCheckedListRoute({ store, durable, bindingsOf, ...(options.events === 'none' ? {} : { runEvents }) });
  const investigationId = options.investigationId ?? INVESTIGATION;
  const hidden = options.hidden ?? new Set<string>();
  const checks: (readonly StoredElements[])[] = [];
  const request = {
    ...accessOf(options, checks),
    principalId: options.principalId ?? PERSON,
    investigation: { id: investigationId, sourceId: SOURCE },
    readElements: async (_scope: unknown, refs: ElementRefs) => {
      reads.gate += 1;
      const asked = keysOf(refs);
      reads.keys += asked.length;
      if (options.failure !== undefined) throw options.failure;
      const nodes = refs.entities.filter((ref) => !hidden.has(viewKeysOf({ ...EMPTY_REFS, entities: [ref] })[0] ?? '')).map((ref) => ({ ref }));
      const edges = refs.edges.filter((ref) => !hidden.has(viewKeysOf({ ...EMPTY_REFS, edges: [ref] })[0] ?? '')).map((ref) => ({ ref }));
      return { nodes, edges, unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0 }, uncounted: 0 } as unknown as SummaryReading;
    },
    packPatterns: () => options.patterns ?? PACK_A,
    policyMasks: async () => options.policyMasks === true,
    ...(options.mayReveal === undefined
      ? {}
      : {
          mayReveal: async () => {
            if (options.mayReveal === 'unknown') throw new Error('no decision');
            return options.mayReveal === true;
          },
        }),
    audit,
    principalRole: 'investigator',
    traceId: 'trace-1',
    sourceReadable: async () => {
      if (options.readable === 'unknown') throw new Error('no decision');
      return options.readable !== false;
    },
  } as unknown as ExtensionRequest;
  const list = async (runId = RUN): Promise<AgentCheckedListResponse> => agentCheckedListResponseSchema.parse(await route.handler({ ...request, params: { id: investigationId, runId } } as ExtensionRequest));
  const refusal = async (runId = RUN): Promise<{ code: string; reason: string | undefined }> => {
    const error = await route.handler({ ...request, params: { id: investigationId, runId } } as ExtensionRequest).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    if (!(error instanceof ExtensionRefusal)) throw new Error('the route answered where it should have refused');
    const refused = error;
    return { code: refused.code, reason: refused.reason };
  };
  return { route, request, reads, checks, eventReads, delivered, queued, list, refusal };
}

export const states = (answer: AgentCheckedListResponse): Record<string, string> => Object.fromEntries(answer.items.map((item) => [item.checkId, item.reason === undefined ? item.state : `${item.state}/${item.reason}`]));
