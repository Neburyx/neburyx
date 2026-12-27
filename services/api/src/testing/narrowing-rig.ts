import type { AskRunner } from '@neburyx/contracts';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import { assembleGate } from '../gate/assemble.js';
import type { ExecuteCall } from '../gate/executor.js';
import { createAskRunnerFactory } from '../ask/ask-runner.js';
import { createSourceAccess } from '../investigations/source-access.js';
import { parseMapping } from '../mapping/load.js';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import { communitySeams } from '../seams/community-seams.js';
import { restrictingPolicy, type Hidden } from './hidden-types-fixtures.js';
import type { AuditEvent, Principal, Seams } from '../seams/seams.js';
import { createSearchService } from '../search/search-service.js';
import { LOCAL_PRINCIPAL, TEST_REFERENCE_KEYS, TestExecutor } from './gate.js';
import { startSearchApp } from './search-app.js';
import { baseSource, fileOf } from './mapping.js';
import { onlineIndexesOf, schemaAnswer, searchModelOf, withSchema, type StoredNode } from './search-fixtures.js';

export const NEEDLE = 'needle';

/** The names one synthetic pack gives to the things the narrowing is about; two packs with different names prove that nothing reads a name of the first. */
export interface NarrowingNames {
  readonly type: string;
  readonly label: string;
  readonly id: string;
  /** The property the narrowed search is about, and the one that holds the text for another entity. */
  readonly property: string;
  readonly other: string;
  /** A `reference` property (the related group). */
  readonly reference: string;
  readonly otherType: string;
  readonly otherLabel: string;
  readonly otherId: string;
}

export const PACK_A: NarrowingNames = { type: 'widget', label: 'Widget', id: 'widgetId', property: 'nickname', other: 'ownerName', reference: 'batchRef', otherType: 'gadget', otherLabel: 'Gadget', otherId: 'gadgetId' };
export const PACK_B: NarrowingNames = { type: 'sprocket', label: 'Sprocket', id: 'sprocketId', property: 'tag', other: 'serial', reference: 'lot', otherType: 'valve', otherLabel: 'Valve', otherId: 'valveId' };

/** A person the pack's relationship type is hidden from, so both entity types stay and the person is restricted all the same. */
export const restrictedTo = (names: NarrowingNames): { readonly policy: Seams['policy']; readonly declaredTypesOf: DeclaredTypesOf } => ({
  policy: restrictingPolicy({ [LOCAL_PRINCIPAL.id]: { relationshipTypes: ['REL'] } }),
  declaredTypesOf: () => ({ entityTypes: new Set([names.type, names.otherType]), relationshipTypes: new Set(['REL']) }),
});

/** The stable IDs of the entities of the type: the one the text matches on the property, the one it matches on the other property, the one it matches on the reference, and `bulk` more that match the property. */
export const T_PROPERTY = 'T-1';
export const T_OTHER = 'T-2';
export const T_REFERENCE = 'T-3';
/** The other type's entity is found by its stable ID, which is the text. */

export function mappingOf(names: NarrowingNames, extra: { readonly piiOther?: boolean; readonly sharedProperty?: boolean; readonly onlyPersonal?: boolean; readonly degreeProperty?: boolean } = {}) {
  const entities = [
    { type: names.type, label: names.label, stable_id: names.id, search: extra.onlyPersonal === true ? [names.other] : [names.property, names.other], reference: extra.onlyPersonal === true ? [] : [names.reference], ...(extra.piiOther === false ? {} : { pii: [{ property: names.other, class: 'name' }] }), ...(extra.degreeProperty === true ? { degree: [{ type: 'REL', direction: 'out', property: names.property }] } : {}) },
    { type: names.otherType, label: names.otherLabel, stable_id: names.otherId, search: extra.sharedProperty === true ? [names.otherId, names.property] : [names.otherId] },
  ];
  const relationships = [{ type: 'REL', from: names.type, to: names.otherType }];
  const sourceOf = (id: string) => baseSource({ id, entities, relationships });
  return parseMapping(fileOf(sourceOf('demo'), sourceOf('locked')), 'neburyx.yaml');
}

function nodesOf(names: NarrowingNames, bulk = 0): StoredNode[] {
  const t = (n: number, properties: Record<string, unknown>): StoredNode => ({ elementId: `4:t:${String(n).padStart(4, '0')}`, label: names.label, properties: { [names.id]: `T-${n}`, [names.property]: 'zzz', [names.other]: 'zzz', [names.reference]: 'zzz', ...properties } });
  return [
    t(1, { [names.property]: NEEDLE }),
    t(2, { [names.other]: NEEDLE }),
    t(3, { [names.reference]: NEEDLE }),
    { elementId: '4:u:0001', label: names.otherLabel, properties: { [names.otherId]: NEEDLE } },
    ...Array.from({ length: bulk }, (_, index) => t(100 + index, { [names.id]: `TP-${index}`, [names.property]: NEEDLE })),
  ];
}

/** The runner of the rig: it holds the services the narrowed search, the lists and the resume need, so each member is present. */
type NarrowingRunner = AskRunner & Required<Pick<AskRunner, 'searchNarrowed' | 'searchableProperties' | 'resume'>>;

export interface NarrowingRig {
  readonly events: AuditEvent[];
  readonly store: { down: boolean };
  readonly executor: TestExecutor;
  readonly searching: ReturnType<typeof createSearchService>;
  readonly runnerOf: (who?: Principal, scope?: { sourceId?: string; mask?: boolean }, signal?: AbortSignal, confirmPerson?: () => Promise<void>) => NarrowingRunner;
  /** Every statement that read data: the schema read is a system read and not counted. */
  readonly dataStatements: () => ExecuteCall[];
  readonly templatesRun: () => string[];
}

const declaredBy =
  (mapping: ReturnType<typeof mappingOf>): DeclaredTypesOf =>
  (sourceId) => {
    const source = mapping.sources.find((candidate) => candidate.id === sourceId);
    return { entityTypes: new Set(source?.entities.map((entity) => entity.type)), relationshipTypes: new Set(source?.relationships.map((relationship) => relationship.type)) };
  };

export function narrowingRig(names: NarrowingNames, options: { readonly bulk?: number; readonly omit?: readonly string[]; readonly unindexed?: readonly string[]; readonly mapping?: ReturnType<typeof mappingOf>; readonly locked?: boolean; readonly hidden?: Hidden; readonly restricted?: { readonly policy: Seams['policy']; readonly declaredTypesOf: DeclaredTypesOf } } = {}): NarrowingRig {
  const mapping = options.mapping ?? mappingOf(names);
  const model = searchModelOf(nodesOf(names, options.bulk ?? 0).filter((node) => !(options.omit ?? []).includes(String(node.properties[node.label === names.label ? names.id : names.otherId]))));
  const indexes = () => schemaAnswer(mapping.sources.flatMap((source) => onlineIndexesOf(source)).filter((row, place, all) => all.findIndex((other) => other.name === row.name && other.property === row.property) === place && !(row.name === names.label && (options.unindexed ?? []).includes(row.property))));
  const executor = new TestExecutor(withSchema(indexes, model));
  const events: AuditEvent[] = [];
  const store = { down: false };
  const defaults = communitySeams();
  const hiding = options.hidden === undefined ? undefined : { policy: restrictingPolicy({ [LOCAL_PRINCIPAL.id]: options.hidden }), declaredTypesOf: declaredBy(mapping) };
  const restricted = options.restricted ?? hiding;
  const declared = restricted === undefined ? {} : { declaredTypesOf: restricted.declaredTypesOf };
  const seams: Pick<Seams, 'policy' | 'coordinator' | 'audit' | 'readAudit'> = {
    policy: restricted?.policy ?? { ...defaults.policy, authorizeSource: (request) => (request.sourceId === 'locked' ? Promise.resolve({ allowed: false, reason: 'not the caller\'s' }) : defaults.policy.authorizeSource(request)) },
    coordinator: defaults.coordinator,
    audit: checkedAuditSink({ record: (event) => (events.push(event), Promise.resolve()) }),
    readAudit: checkedAuditSink({ record: (event) => (store.down ? Promise.reject(new Error('the store is down')) : (events.push(event), Promise.resolve())) }),
  };
  const parts = assembleGate({ mapping, seams, executor, logger: { warn: () => undefined }, clock: () => 1_000_000, referenceKeys: TEST_REFERENCE_KEYS, ...declared });
  const access = createSourceAccess({ durableAudit: seams.audit, mapping, seams, ...declared, logger: { warn: () => undefined } });
  const searching = createSearchService({ gate: parts.gate, access, indexes: parts.indexes, references: TEST_REFERENCE_KEYS, clock: () => 1_000_000 });
  const unused = { run: () => Promise.reject(new Error('not used by a search')) } as never;
  const factory = createAskRunnerFactory({ templateRuns: unused, entities: unused, degrees: unused, expansions: unused, derivedNeighbors: unused, edges: unused, searching, paths: unused, savedRuns: unused, fileQueries: unused, mapping, access, views: access });
  return {
    events,
    store,
    executor,
    searching,
    runnerOf: (who = LOCAL_PRINCIPAL, scope = {}, signal, confirmPerson) => (factory({ principal: who, traceId: 'trace-1', ...(signal === undefined ? {} : { signal }), ...(confirmPerson === undefined ? {} : { confirmPerson }) })({ sourceId: scope.sourceId ?? 'demo', mask: scope.mask ?? false })) as NarrowingRunner,
    dataStatements: () => executor.calls.filter((call) => call.templateId !== 'schema-indexes'),
    templatesRun: () => executor.calls.map((call) => call.templateId),
  };
}

/** The application with the search route over the same mapping and entities as the rig, for the cases that post to the route as the web client does. */
export function narrowingApp(names: NarrowingNames): ReturnType<typeof startSearchApp> {
  return startSearchApp({ mapping: mappingOf(names), respond: searchModelOf(nodesOf(names, 0)) });
}
