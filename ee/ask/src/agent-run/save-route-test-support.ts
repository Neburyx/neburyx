import { createHmac } from 'node:crypto';
import {
  ExtensionRefusal,
  type HiddenTypes,
  savedCheckedListDocumentSchema,
  savedCheckedListResponseSchema,
  saveCheckedListResponseSchema,
  type SavedCheckedListResponse,
  type AuditEvent,
  type AuditSink,
  type ElementRefs,
  type ExtensionRequest,
  type PackPatternList,
  type SavedCheckedListDocument,
  type StoredElements,
  type SummaryReading,
} from '@neburyx/contracts';
import { viewKeysOf } from '@neburyx/ee-assistant-agent';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import { INVESTIGATION, PERSON, SOURCE, accessOf, finishedRun, storeWith, type AccessOptions } from './checked-list-test-support.js';
import type { RunRow } from './model.js';
import { createRunRecordReader } from './record.js';
import { createSaveCheckedListRoute, createShowSavedListRoute } from './saved-list.js';
import type { HeldInvestigation, OwnSavedList, SavedListStore, SavedListTransaction } from './saved-list-store.js';

/** The fixtures of the save route's suites: an in-memory store of saved lists whose transaction commits only when its work returns, a durable writer that keeps what it is given and the route over a finished run. */
export const LIST_ID = '0192f000-0000-7000-8000-0000000000d1';
export const SAVED_AT = new Date('2026-12-07T10:00:00.000Z');
const EMPTY_REFS: ElementRefs = { entities: [], edges: [], aggregates: [], derived: [] };

interface Stored {
  readonly investigationId: string;
  readonly document: SavedCheckedListDocument;
}

/** An in-memory saved-list store whose transaction commits only when its work returns, and which logs the order of what it is asked. */
function memoryLists(log: string[], investigation: HeldInvestigation | undefined = { status: 'open', sourceIdentity: 'identity-1' }) {
  const rows = new Map<string, Stored>();
  const state: { investigation: HeldInvestigation | undefined; held: HeldInvestigation | undefined; bindings: RunRow | undefined; holding: boolean } = {
    investigation,
    held: investigation,
    bindings: undefined,
    holding: false,
  };
  const transactionAudit = { query: async () => ({ rows: [] }) };
  const lists: SavedListStore = {
    async readInvestigation() {
      log.push('read-investigation');
      return state.investigation;
    },
    async transaction<T>(work: (transaction: SavedListTransaction) => Promise<T>): Promise<T> {
      log.push('begin');
      const pending = new Map(rows);
      const transaction: SavedListTransaction = {
        async holdInvestigation() {
          log.push('hold');
          state.holding = true;
          return state.held;
        },
        async findOwn(_investigationId, savedBy): Promise<OwnSavedList | undefined> {
          const own = pending.get(savedBy);
          return own === undefined ? undefined : { listId: own.document.listId, runId: own.document.runId, savedAt: own.document.savedAt };
        },
        async runBindings() {
          const row = state.bindings;
          return row === undefined ? undefined : { policyVersion: row.policyVersion, mask: row.mask, mappingVersion: row.mappingVersion, planVersion: row.planVersion };
        },
        async replaceOwn(investigationId, document) {
          log.push('replace');
          const parsed = savedCheckedListDocumentSchema.parse(document);
          const replaced = pending.get(parsed.savedBy)?.document.listId;
          pending.set(parsed.savedBy, { investigationId, document: parsed });
          return replaced === undefined ? {} : { replaced };
        },
        audit: transactionAudit,
      };
      try {
        const result = await work(transaction);
        rows.clear();
        for (const [saver, row] of pending) rows.set(saver, row);
        log.push('commit');
        return result;
      } catch (error) {
        log.push('rollback');
        throw error;
      } finally {
        state.holding = false;
      }
    },
    async readShown() {
      return undefined;
    },
    async hasShown() {
      return false;
    },
    async close() {},
  };
  return { lists, rows, state, transactionAudit };
}

/** A durable writer that keeps an event only when it was written with the store's transaction. */
function durableWriter(log: string[], fails = false) {
  const events: { readonly event: AuditEvent; readonly transaction: unknown }[] = [];
  const sink: AuditSink = checkedAuditSink({
    async record(event, options) {
      log.push('audit');
      if (fails) throw new Error('the audit store is down');
      events.push({ event, transaction: options?.transaction });
    },
  });
  return { sink, events };
}

export interface SaveRigOptions extends AccessOptions {
  readonly row?: RunRow;
  readonly hidden?: ReadonlySet<string>;
  readonly durable?: 'fails' | 'none';
  readonly investigation?: HeldInvestigation;
  /** The scope now, over the run's own. */
  readonly scope?: Partial<{ policyVersion: string; mask: boolean; mappingVersion: string; patternListVersion: string }>;
  /** The plan version the server runs now. */
  readonly planVersion?: string;
  readonly principalId?: string;
  /** What the host's check of the investigation rejects with: its source re-pointed or removed, or the investigation lost. */
  readonly unreadable?: unknown;
  /** The run the body names, when it is not the rig's run. */
  readonly runId?: string;
  /** The pack's pattern list the source has now. */
  readonly patterns?: PackPatternList;
}

export function saveRig(options: SaveRigOptions = {}) {
  const log: string[] = [];
  const row = options.row ?? finishedRun();
  const store = storeWith(row);
  const { lists, rows, state, transactionAudit } = memoryLists(log, options.investigation);
  state.bindings = row;
  const writer = durableWriter(log, options.durable === 'fails');
  const queued: AuditEvent[] = [];
  const readRecord = createRunRecordReader({
    store,
    planVersion: options.planVersion ?? row.planVersion,
    resolveScope: async () => ({
      status: 'ok',
      scope: { policyVersion: row.policyVersion, mappingVersion: row.mappingVersion, patternListVersion: row.patternListVersion, sourceId: row.sourceId, mask: row.mask, ...options.scope },
    }),
  });
  const route = createSaveCheckedListRoute({ runs: store, readRecord, lists, durable: () => (options.durable === 'none' ? undefined : writer.sink), newId: () => LIST_ID, now: () => SAVED_AT });
  const hidden = options.hidden ?? new Set<string>();
  const reads: { keys: number; underLock: number } = { keys: 0, underLock: 0 };
  const request = {
    ...accessOf(options),
    principalId: options.principalId ?? PERSON,
    principalRole: 'investigator',
    traceId: 'trace-1',
    policyMasks: async () => false,
    signText: (text: string) => createHmac('sha256', 'a-test-key').update(text).digest('hex'),
    params: { id: INVESTIGATION },
    body: { runId: options.runId ?? row.id },
    investigation: { id: INVESTIGATION, sourceId: SOURCE },
    audit: checkedAuditSink({ record: async (event: AuditEvent) => void queued.push(event) }),
    investigationReadable: async () => {
      log.push('investigation-readable');
      if (options.unreadable !== undefined) throw options.unreadable;
    },
    readElements: async (_scope: unknown, refs: ElementRefs) => {
      log.push('gate-read');
      if (state.holding) reads.underLock += 1;
      reads.keys += viewKeysOf(refs).length;
      const nodes = refs.entities.filter((ref) => !hidden.has(viewKeysOf({ ...EMPTY_REFS, entities: [ref] })[0] ?? '')).map((ref) => ({ ref, properties: SEEDED_PROPERTIES }));
      return { nodes, edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0 }, uncounted: 0 } as unknown as SummaryReading;
    },
    packPatterns: () => options.patterns ?? { version: row.patternListVersion, patterns: [] },
  } as unknown as ExtensionRequest;
  const save = async () => saveCheckedListResponseSchema.parse(await route.handler(request));
  /** What the route threw, as it threw it. */
  const thrown = async (): Promise<unknown> => {
    const error = await route.handler(request).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    if (error === undefined) throw new Error('the route answered where it should have refused');
    return error;
  };
  const refusal = async (): Promise<ExtensionRefusal> => {
    const error = await thrown();
    if (!(error instanceof ExtensionRefusal)) throw new Error('the route threw something other than a refusal');
    return error;
  };
  return { route, request, save, thrown, refusal, rows, log, writer, queued, reads, transactionAudit, row, state };
}

export const SEEDED_VALUE = 'Seeded value 4471';
/** The values the gate's fixture answers carry: a name, a phone-like, an address-like and a title-like value and a property value; none may reach a stored row, an event, an answer or an error. */
export const SEEDED_PROPERTIES = { name: SEEDED_VALUE, phone: '+1 555 0100 4471', street: '41 Seeded Lane, Unit 7', heading: 'Seeded heading 4471', amount: 4471.25 };
export const CURRENT_PLAN = 'plan.1';
export const SHOWN_LIST_ID = '0192f000-0000-7000-8000-00000000cc01';

/** The document the save route stored for the fixture run. */
export async function savedDocument(options: SaveRigOptions = {}): Promise<SavedCheckedListDocument> {
  const rig = saveRig(options);
  await rig.save();
  const document = rig.rows.get(PERSON)?.document;
  if (document === undefined) throw new Error('the fixture run was not saved');
  return document;
}

export interface ShowOptions extends AccessOptions {
  /** Whether the policy masks the reader. */
  readonly policyMasks?: boolean;
  readonly stored?: { readonly document: SavedCheckedListDocument; readonly saverName: string } | undefined;
  /** What the durable audit writer rejects with; absent, it takes every event. */
  readonly auditFailure?: Error;
  readonly hidden?: ReadonlySet<string>;
  readonly policyVersion?: string;
  readonly mappingVersion?: string;
  readonly planVersion?: string;
  readonly query?: Record<string, string>;
  /** What the host's check of the investigation rejects with. */
  readonly unreadable?: unknown;
  /** What the gate's read throws. */
  readonly failure?: unknown;
  /** How many of the gate's first reads throw `failure`; every read when absent. */
  readonly failures?: number;
  /** The readers the host binds the investigation for, as it does for one who may open it; its owner alone when absent. */
  readonly readers?: readonly string[];
  /** Whether the person may still read the source; they may when absent, and `unknown` is a check that cannot answer. */
  readonly readable?: boolean | 'unknown';
  /** Whether the person may read the source without the mask; absent, the host cannot say. */
  readonly mayReveal?: boolean;
  /** The queued audit writer rejects every event. */
  readonly queueFails?: boolean;
  /** The pack's pattern list the reader has now; the fixture run's when absent. */
  readonly patterns?: PackPatternList;
  /** What the look at the source's version is refused with. */
  readonly versionFailure?: Error;
  /** The check of the source's version fails as one that could not be made. */
  readonly policyFault?: boolean;
  /** The labels of the patterns the reader is offered now; absent, the host lists none. */
  readonly offered?: readonly string[];
  /** What is hidden of the source when read anew during the request; absent, the host cannot read it anew. */
  readonly hiddenNow?: { readonly types: HiddenTypes | undefined };
}

export function showRig(options: ShowOptions) {
  const reads: { calls: number; keys: number; masks: boolean[] } = { calls: 0, keys: 0, masks: [] };
  const lists: Pick<SavedListStore, 'readShown'> = { readShown: async () => (options.stored === undefined ? undefined : { id: SHOWN_LIST_ID, ...options.stored }) };
  const delivered: AuditEvent[] = [];
  const durable = () => checkedAuditSink({ record: async (event: AuditEvent) => (options.auditFailure === undefined ? void delivered.push(event) : Promise.reject(options.auditFailure)) });
  const queued: AuditEvent[] = [];
  const audit = checkedAuditSink({ record: async (event: AuditEvent) => (options.queueFails === true ? Promise.reject(new Error('down')) : void queued.push(event)) });
  const route = createShowSavedListRoute({ lists, durable, planVersion: () => options.planVersion ?? CURRENT_PLAN });
  const hidden = options.hidden ?? new Set<string>();
  const checks: (readonly StoredElements[])[] = [];
  const request = (principalId = PERSON) =>
    ({
      ...accessOf(options, checks),
      ...(options.hiddenNow === undefined ? {} : { hiddenTypesNow: async () => options.hiddenNow?.types }),
      principalId,
      principalRole: 'investigator',
      traceId: 'trace-1',
      policyMasks: async () => options.policyMasks === true,
      ...(options.mayReveal === undefined ? {} : { mayReveal: async () => options.mayReveal === true }),
      // a view that maps every role, so that the reader's own run would make every check of the plan
      analysisRoles: () => ({ actors: ['Item'], identifiers: [{ entityType: 'Item' }], relationships: [{ type: 'HOLDS', valueProperty: 'heft', hasTime: true }], intermediaries: [] }),
      typeDescriptions: () => ({ entityTypes: [{ type: 'Item' }], relationshipTypes: [{ type: 'HOLDS' }] }),
      relationshipEnds: () => [{ type: 'HOLDS', from: 'Item', to: 'Item' }],
      params: { id: INVESTIGATION },
      query: options.query ?? {},
      // the host binds the investigation only for a reader who may open it: today, its owner
      ...((options.readers ?? [PERSON]).includes(principalId) ? { investigation: { id: INVESTIGATION, sourceId: SOURCE } } : {}),
      audit,
      sourceReadable: async () => {
        if (options.readable === 'unknown') throw new Error('no decision');
        return options.readable !== false;
      },
      investigationReadable: async () => {
        if (options.unreadable !== undefined) throw options.unreadable;
      },
      // with no sign-in the version is answered for every source
      policyVersion: () => {
        if (options.versionFailure !== undefined) return Promise.reject(options.versionFailure);
        if (options.policyFault === true) return Promise.reject(Object.assign(new Error('no decision could be made'), { code: 'INTERNAL_ERROR' }));
        return options.readable === false && options.policyVersion !== 'none' ? Promise.reject(new Error('no decision')) : Promise.resolve(options.policyVersion ?? 'p1');
      },
      mappingVersion: () => options.mappingVersion ?? 'm1',
      packPatterns: () => options.patterns ?? { version: options.offered === undefined ? finishedRun().patternListVersion : `patterns:${options.offered.join('|')}`, patterns: (options.offered ?? []).map((label, at) => ({ id: `p${at}`, label, anchorType: 'Item', form: { kind: 'preset', template: 'shared-attribute', parameters: {} } })) },
      readElements: async (scope: { mask: boolean }, refs: ElementRefs) => {
        reads.calls += 1;
        reads.masks.push(scope.mask);
        reads.keys += viewKeysOf(refs).length;
        if (options.failure !== undefined && (options.failures === undefined || reads.calls <= options.failures)) throw options.failure;
        const nodes = refs.entities.filter((ref) => !hidden.has(viewKeysOf({ ...EMPTY_REFS, entities: [ref] })[0] ?? '')).map((ref) => ({ ref, properties: SEEDED_PROPERTIES }));
        return { nodes, edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0 }, uncounted: 0 } as unknown as SummaryReading;
      },
    }) as unknown as ExtensionRequest;
  const show = async (principalId?: string): Promise<SavedCheckedListResponse> => savedCheckedListResponseSchema.parse(await route.handler(request(principalId)));
  const thrown = async (principalId?: string): Promise<unknown> =>
    route.handler(request(principalId)).then(
      () => undefined,
      (caught: unknown) => caught,
    );
  return { route, show, thrown, reads, checks, delivered, queued };
}
