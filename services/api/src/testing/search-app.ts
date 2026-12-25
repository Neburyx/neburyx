import { rmSync } from 'node:fs';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import { createSchemaReadTally, type SchemaReadTally } from '../gate/schema-read-tally.js';
import { afterAll } from 'vitest';
import { buildApp } from '../app.js';
import type { AssembleOptions } from '../gate/assemble.js';
import { lookupAnswer } from './held-elements.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import type { Gate, IndexReader } from '../gate/types.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import type { MappingModel } from '../mapping/model.js';
import { communitySeams } from '../seams/community-seams.js';
import { notingRefusals } from '../seams/refusal-note.js';
import type { AuditEvent, Seams } from '../seams/seams.js';
import { memoryAppStore } from './app-store.js';
import { entityRows, plainNode } from './entity-fixtures.js';
import { TEST_REFERENCE_KEYS, TestExecutor } from './gate.js';
import { RELATED_CONTEXT_ID } from '../gate/templates/related-context.js';
import { facetRowOf, withOnlineIndexes } from './search-fixtures.js';
import { baseSource, fileOf } from './mapping.js';
import { testSourceGate } from './source-gate.js';
import { makeWebRoot } from './web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const SEARCH_ENTITIES = [
  { type: 'widget', label: 'Widget', stable_id: 'widgetId', search: ['widgetId', 'ownerName'], pii: [{ property: 'ownerName', class: 'name' }] },
  { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId', search: ['gadgetId'] },
];

export const RELATED_ENTITIES = [
  { type: 'widget', label: 'Widget', stable_id: 'widgetId', search: ['widgetId', 'ownerName'], reference: ['batchRef', 'ownerRef'], pii: [{ property: 'ownerName', class: 'name' }, { property: 'ownerRef', class: 'text' }] },
  { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId', search: ['gadgetId'], reference: ['widgetRef'] },
  { type: 'part', label: 'Part', stable_id: 'partId', search: ['partId'] },
];

/** A mapping of the source `demo`, with the entity types of `SEARCH_ENTITIES` unless the overrides give others. */
export const searchMappingOf = (overrides: Record<string, unknown> = {}): MappingModel =>
  parseMapping(fileOf(baseSource({ id: 'demo', entities: SEARCH_ENTITIES, relationships: [], ...overrides })), 'neburyx.yaml');

export const widget = (index: number, extra: Record<string, unknown> = {}) => plainNode(['Widget'], { widgetId: `W-${String(index).padStart(3, '0')}`, ...extra }, `4:s:${index}`);
export const widgets = (count: number) => Array.from({ length: count }, (_, index) => widget(index + 1));

/** An executor that answers every read with the first rows that fit the row limit. */
export function answering(rows: readonly Record<string, unknown>[]): (call: ExecuteCall) => Promise<ExecuteOutcome> {
  return (call) => Promise.resolve(call.templateId === 'search-facets' ? facetRowOf(call, rows.length) : entityRows(...rows.slice(0, call.rowLimit)));
}

export interface SearchAppOptions {
  readonly rows?: readonly Record<string, unknown>[];
  readonly mapping?: MappingModel;
  readonly respond?: (call: ExecuteCall) => Promise<ExecuteOutcome>;
  /** The elements the source holds for the lookup of a value written for a question, as `type/id`; absent, it holds every one asked for. */
  readonly held?: readonly string[];
  /** The node the batched read of elements answers for a reference, where a case needs more on it than its stable ID; absent, a node of the stable ID alone. */
  readonly element?: (entityType: string, stableId: string) => Record<string, unknown> | undefined;
  /** Answers the relationship context read, which `respond` is not asked; absent, it finds no relationship. */
  readonly context?: (call: ExecuteCall) => Promise<ExecuteOutcome>;
  /** True when `respond` answers the schema read itself; otherwise every index of the mapping is online. */
  readonly ownSchema?: boolean;
  readonly policy?: Seams['policy'];
  readonly coordinator?: Seams['coordinator'];
  /** The types a restricting policy is checked against; only a test gives them. */
  readonly declaredTypesOf?: AssembleOptions['declaredTypesOf'];
  readonly audit?: Seams['audit'];
  /** Where the event of a read goes; absent, the `audit` member, as in a seam with no queue. */
  readonly readAudit?: Seams['readAudit'];
  readonly redact?: AssembleOptions['redact'];
  readonly catalog?: AssembleOptions['catalog'];
  readonly fileQueries?: AssembleOptions['fileQueries'];
  readonly schemaReadReuseMs?: AssembleOptions['schemaReadReuseMs'];
  /** The count of schema reads by trace the gate and the application share; absent, one of the rig's own. */
  readonly schemaReadTally?: SchemaReadTally;
  /** Puts a stand-in between the application and the gate's reads, which the application then calls. */
  readonly between?: (parts: { readonly gate: Gate; readonly indexes: IndexReader }) => { readonly gate: Gate; readonly indexes: IndexReader };
  /** Further options of the application, which win over the ones this rig sets. */
  readonly appOptions?: Partial<Parameters<typeof buildApp>[0]>;
}

export async function startSearchApp(options: SearchAppOptions = {}) {
  const mapping = options.mapping ?? searchMappingOf();
  const first = mapping.sources[0];
  if (first === undefined) throw new Error('the mapping has no source');
  const scripted = options.respond ?? answering(options.rows ?? [widget(1)]);
  // the batched read of elements, which is how a value written for a question is looked up, is answered from the mapping: the source holds the elements a case writes ids for
  const answer = (call: ExecuteCall): Promise<ExecuteOutcome> => Promise.resolve(lookupAnswer(call, mapping, scripted, options.held, options.element)) as Promise<ExecuteOutcome>;
  const data = (call: ExecuteCall): Promise<ExecuteOutcome> => (call.templateId === RELATED_CONTEXT_ID ? (options.context ?? (() => Promise.resolve<ExecuteOutcome>({ status: 'rows', rows: [] })))(call) : answer(call));
  const executor = new TestExecutor(options.ownSchema === true ? data : withOnlineIndexes(first, data));
  const events: AuditEvent[] = [];
  const defaults = communitySeams();
  const lines: string[] = [];
  const audit = checkedAuditSink(options.audit ?? { record: (event: AuditEvent) => Promise.resolve(void events.push(event)) });
  const seams = { policy: options.policy ?? defaults.policy, coordinator: options.coordinator ?? defaults.coordinator, audit: notingRefusals(audit), readAudit: notingRefusals(options.readAudit === undefined ? audit : checkedAuditSink(options.readAudit)) };
  const schemaReads = options.schemaReadTally ?? createSchemaReadTally();
  const parts = testSourceGate(mapping, {
    executor,
    seams,
    ...(options.redact === undefined ? {} : { redact: options.redact }),
    ...(options.declaredTypesOf === undefined ? {} : { declaredTypesOf: options.declaredTypesOf }),
    ...(options.catalog === undefined ? {} : { catalog: options.catalog }),
    ...(options.fileQueries === undefined ? {} : { fileQueries: options.fileQueries }),
    ...(options.schemaReadReuseMs === undefined ? {} : { schemaReadReuseMs: options.schemaReadReuseMs }),
    schemaReadTally: schemaReads,
    referenceKeys: TEST_REFERENCE_KEYS,
  });
  const store = memoryAppStore();
  const used = options.between?.(parts) ?? parts;
  const app = await buildApp({ webRoot, logger: createLogger({ write: (line: string) => void lines.push(line) }), store, mapping, seams: { ...defaults, ...seams }, gate: used.gate, indexes: used.indexes, schemaReads, referenceKeys: TEST_REFERENCE_KEYS, declaredTypesOf: options.declaredTypesOf, ...options.appOptions });
  return { app, executor, events, lines, gate: parts.gate, mapping, store };
}

export type SearchApp = Awaited<ReturnType<typeof startSearchApp>>;

export const postSearch = (app: SearchApp['app'], payload: unknown) =>
  app.inject({ method: 'POST', url: '/v1/search/entities', payload: JSON.stringify(payload), headers: { 'content-type': 'application/json' } });

export const postMore = (app: SearchApp['app'], payload: unknown) =>
  app.inject({ method: 'POST', url: '/v1/search/entities/more', payload: JSON.stringify(payload), headers: { 'content-type': 'application/json' } });

export const prefixCalls = (executor: TestExecutor) => executor.calls.filter((call) => call.templateId === 'entity-search-prefix');
export const searchCalls = (executor: TestExecutor) => executor.calls.filter((call) => call.templateId === 'entity-search');
export const relatedCalls = (executor: TestExecutor) => executor.calls.filter((call) => call.templateId === 'entity-related');
export const facetCalls = (executor: TestExecutor) => executor.calls.filter((call) => call.templateId === 'search-facets');
export const contextCalls = (executor: TestExecutor) => executor.calls.filter((call) => call.templateId === 'entity-related-context');
export const evidenceCalls = (executor: TestExecutor) => executor.calls.filter((call) => call.templateId === 'relationship-evidence');
