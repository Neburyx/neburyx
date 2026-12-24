import { createAskRunnerFactory } from '../../../services/api/src/ask/ask-runner.js';
import { assembleGate } from '../../../services/api/src/gate/assemble.js';
import type { ExecuteCall, ExecuteOutcome } from '../../../services/api/src/gate/executor.js';
import { createEntityReader } from '../../../services/api/src/entities/entity-reader.js';
import { createExpandService } from '../../../services/api/src/graph/expand-service.js';
import { createSourceAccess } from '../../../services/api/src/investigations/source-access.js';
import { parseMapping } from '../../../services/api/src/mapping/load.js';
import { communitySeams } from '../../../services/api/src/seams/community-seams.js';
import type { Seams } from '../../../services/api/src/seams/seams.js';
import { entityRows } from '../../../services/api/src/testing/entity-fixtures.js';
import { LOCAL_PRINCIPAL, TEST_REFERENCE_KEYS, TestExecutor } from '../../../services/api/src/testing/gate.js';
import { baseSource, fileOf } from '../../../services/api/src/testing/mapping.js';
import { NEEDLE, PACK_A, PACK_B, narrowingRig, type NarrowingNames } from '../../../services/api/src/testing/narrowing-rig.js';
import { plainNode, plainRelationship } from '../../../services/api/src/testing/normalize-fixtures.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../../../services/api/src/testing/search-fixtures.js';
import { EXPAND_GATE_READS, SEARCH_GATE_READS, expandNamesOf, expandOperation, searchEntitiesOperation } from '@neburyx/ee-assistant-agent';
import { createGateReader, searchableTypesOf } from '@neburyx/ee-ai-runtime';
import { describe, expect, it } from 'vitest';

/**
 * The reads a call of each starter tool makes at the source, counted at the executor of the real gate (the schema read and every data statement), against the reads the host declares and charges: the reader asks the budget for
 * the declared maximum less the unit the dispatch spent, so a call whose statements stay under the maximum is never read past what it paid for. Two packs with other names prove nothing here reads a name of the first.
 */
const never = new AbortController().signal;
const GUARD = 'the core returned a node with canInspect false to the starter tools: they now leave such a node out after the core has cut the page, which can change a cursor, a status and a facet. The follow-up (core: derive the page from authorized rows; paired sources differing only by hidden rows on both sides of the page boundary, comparing results and audit outcomes) must land before the core ever returns one';

describe.each([['first pack', PACK_A], ['second pack', PACK_B]] as const)('search_entities at the source on the %s', (_label, names: NarrowingNames) => {
  it('sends no more statements for the first page and for each resumed page than the call is charged, and charges the declared maximum before any statement', async () => {
    const rigged = narrowingRig(names, { bulk: 60 });
    const runner = (scope: { sourceId: string; mask: boolean }) => rigged.runnerOf(LOCAL_PRINCIPAL, scope);
    const types = await searchableTypesOf({ runner }, { sourceId: 'demo', mask: false });
    const charges: { units: number; statementsBefore: number }[] = [];
    const reader = createGateReader({
      gate: { runner, sourceReadable: () => Promise.resolve() },
      binding: { sourceId: 'demo', mask: false },
      operations: [searchEntitiesOperation(types)],
      spendReads: (units) => (charges.push({ units, statementsBefore: rigged.executor.calls.length }), true),
    });
    let continuation: string | undefined;
    for (let page = 0; page < 3; page += 1) {
      const before = rigged.executor.calls.length;
      const result = await reader.read({ operation: 'search_entities', parameters: { property: names.property, value: NEEDLE }, ...(continuation === undefined ? {} : { continuation }) }, never);
      expect(['ok', 'partial']).toContain(result.status);
      expect(rigged.executor.calls.length - before).toBeLessThanOrEqual(SEARCH_GATE_READS);
      expect(charges[page]).toEqual({ units: SEARCH_GATE_READS - 1, statementsBefore: before });
      continuation = result.status === 'ok' || result.status === 'partial' ? result.continuation : undefined;
      if (continuation === undefined) break;
    }
    expect(charges.length).toBeGreaterThanOrEqual(2);
    const direct = await runner({ sourceId: 'demo', mask: false }).searchNarrowed({ params: { entityTypes: types.filter((type) => type.exact.includes(names.property)).map((type) => type.entityType), text: NEEDLE }, narrow: { group: 'exact', property: names.property } });
    const nodes = direct.status === 'ok' ? direct.result.result.exact : [];
    expect(nodes.length).toBeGreaterThan(0);
    for (const node of nodes) expect(node.authorization.canInspect, GUARD).toBe(true);
  });

  it('answers a value of 200 code points as a parameter only: it is in the statement parameters and nowhere in the statement text', async () => {
    const rigged = narrowingRig(names, { bulk: 1 });
    const runner = (scope: { sourceId: string; mask: boolean }) => rigged.runnerOf(LOCAL_PRINCIPAL, scope);
    const types = await searchableTypesOf({ runner }, { sourceId: 'demo', mask: false });
    const reader = createGateReader({ gate: { runner, sourceReadable: () => Promise.resolve() }, binding: { sourceId: 'demo', mask: false }, operations: [searchEntitiesOperation(types)], spendReads: () => true });
    const value = `é${'ü'.repeat(198)}ß`;
    expect([...value]).toHaveLength(200);
    await reader.read({ operation: 'search_entities', parameters: { property: names.property, value } }, never);
    const data = rigged.dataStatements();
    expect(data.length).toBeGreaterThan(0);
    expect(data.some((statement) => JSON.stringify(statement.parameters).includes(value))).toBe(true);
    for (const statement of data) expect(statement.cypher).not.toContain(value);
  });
});

interface ExpandNames {
  readonly hub: string;
  readonly hubId: string;
  readonly leaf: string;
  readonly leafId: string;
  readonly rel: string;
  readonly relId: string;
}
const EXPAND_PACKS: readonly (readonly [string, ExpandNames])[] = [
  ['first pack', { hub: 'hub', hubId: 'hubId', leaf: 'leaf', leafId: 'leafId', rel: 'LINKED', relId: 'relId' }],
  ['second pack', { hub: 'depot', hubId: 'depotNo', leaf: 'crate', leafId: 'crateNo', rel: 'HOLDS', relId: 'holdId' }],
];

describe.each(EXPAND_PACKS)('expand at the source on the %s', (_label, names) => {
  it.each([[false], [true]])('sends no more statements for the first page and for each resumed page than the call is charged (a cut window: %s)', async (windowed) => {
    const label = (type: string) => type.charAt(0).toUpperCase() + type.slice(1);
    const source = baseSource({ id: 'demo', entities: [{ type: names.hub, label: label(names.hub), stable_id: names.hubId }, { type: names.leaf, label: label(names.leaf), stable_id: names.leafId }], relationships: [{ type: names.rel, from: names.hub, to: names.leaf, stable_id: names.relId, observed_at: 'seenAt' }] });
    const mapping = parseMapping(fileOf(source), 'neburyx.yaml');
    const hub = plainNode([label(names.hub)], { [names.hubId]: 'H-1' }, 'e-hub');
    const leaf = (index: number) => plainNode([label(names.leaf)], { [names.leafId]: `l${index}` }, `e-l${index}`);
    const rows = Array.from({ length: 5 }, (_unused, index) => ({ a: hub, m: leaf(index), rel: plainRelationship(names.rel, hub, leaf(index), { [names.relId]: `r${index}` }, `rel-${index}`), phase: 2, ts: null, id: `r${index}`, rtype: names.rel, dir: 'out', ntype: names.leaf }));
    const respond = async (call: ExecuteCall): Promise<ExecuteOutcome> => {
      if (call.templateId === 'entity-load') return entityRows(hub);
      const cursor = call.parameters['cursor'];
      const after = typeof cursor === 'object' && cursor !== null && 'id' in cursor ? String(cursor.id) : undefined;
      return { status: 'rows', rows: [...rows].sort((first, second) => (first.id < second.id ? 1 : -1)).filter((row) => after === undefined || row.id < after).slice(0, call.rowLimit) };
    };
    const executor = new TestExecutor(withSchema(() => schemaAnswer(mapping.sources.flatMap((entry) => onlineIndexesOf(entry))), respond));
    const defaults = communitySeams();
    const seams: Pick<Seams, 'policy' | 'coordinator' | 'audit' | 'readAudit'> = { policy: defaults.policy, coordinator: defaults.coordinator, audit: { record: () => Promise.resolve() }, readAudit: { record: () => Promise.resolve() } };
    const parts = assembleGate({ mapping, seams, executor, logger: { warn: () => undefined }, clock: () => 1_000_000, referenceKeys: TEST_REFERENCE_KEYS });
    const access = createSourceAccess({ mapping, seams, durableAudit: seams.audit, logger: { warn: () => undefined } });
    const entities = createEntityReader({ gate: parts.gate, mapping, access });
    const expansions = createExpandService({ gate: parts.gate, access, entities, rankedReads: { check: () => Promise.resolve() }, now: () => new Date(1_000_000) });
    const unused = { run: () => Promise.reject(new Error('not used')) } as never;
    const factory = createAskRunnerFactory({ templateRuns: unused, entities: unused, degrees: unused, expansions, derivedNeighbors: unused, edges: unused, searching: { search: () => Promise.reject(new Error('not used')), more: () => Promise.reject(new Error('not used')) } as never, paths: unused, savedRuns: unused, fileQueries: unused, mapping, views: unused });
    const charges: { units: number; statementsBefore: number }[] = [];
    const reader = createGateReader({
      gate: { runner: (scope) => factory({ principal: LOCAL_PRINCIPAL, traceId: 'trace-1' })(scope), sourceReadable: () => Promise.resolve() },
      binding: { sourceId: 'demo', mask: false },
      operations: [expandOperation(expandNamesOf({ entityTypes: [{ type: names.hub, label: '', displayName: '' }, { type: names.leaf, label: '', displayName: '' }], relationshipTypes: [{ type: names.rel }] }), { pageSize: 2 })],
      spendReads: (units) => (charges.push({ units, statementsBefore: executor.calls.length }), true),
    });
    let continuation: string | undefined;
    for (let page = 0; page < 3; page += 1) {
      const before = executor.calls.length;
      const result = await reader.read({ operation: 'expand_neighbours', parameters: { entity: { sourceId: 'demo', entityType: names.hub, stableId: 'H-1' }, neighbourTypes: [names.leaf], direction: 'out', ...(windowed ? { from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' } : {}) }, limits: { pageSize: 2 }, ...(continuation === undefined ? {} : { continuation }) }, never);
      expect(result).toMatchObject({ status: expect.stringMatching(/^(ok|partial)$/u) });
      expect(executor.calls.length - before).toBeLessThanOrEqual(EXPAND_GATE_READS);
      // a cut page of a window also reads the count, which reuses the schema read of its trace: its statement is inside the charge
      if (windowed && page === 0) expect(executor.calls.slice(before).map((call) => call.templateId)).toEqual(['schema-indexes', 'expand-neighbors', 'expand-count']);
      expect(charges[page]).toEqual({ units: EXPAND_GATE_READS - 1, statementsBefore: before });
      continuation = result.status === 'ok' || result.status === 'partial' ? result.continuation : undefined;
      if (continuation === undefined) break;
    }
    expect(charges.length).toBeGreaterThanOrEqual(2);
    const direct = await factory({ principal: LOCAL_PRINCIPAL, traceId: 't' })({ sourceId: 'demo', mask: false }).run({ templateId: 'expand', params: { ref: { entityType: names.hub, stableId: 'H-1' }, neighborTypes: [names.leaf], direction: 'out', limit: 2 } });
    const nodes = direct.status === 'ok' && direct.result.templateId === 'expand' ? direct.result.result.nodes : [];
    expect(nodes.length).toBeGreaterThan(0);
    for (const node of nodes) expect(node.authorization.canInspect, GUARD).toBe(true);
  });
});
