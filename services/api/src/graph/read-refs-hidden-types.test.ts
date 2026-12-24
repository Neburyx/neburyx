import { readRefsResponseSchema, type ReadRefsRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ShownReader } from '../exports/shown-reader.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';
import { createSourceAccess } from '../investigations/source-access.js';
import { communitySeams } from '../seams/community-seams.js';
import { plainNode, plainRelationship } from '../testing/normalize-fixtures.js';
import { createSourceElementsReader } from './elements-reader.js';

const mapping = hiddenMapping();

const personNode = (id: string) => plainNode(['Person'], { id }, `4:s:${id}`);
const itemNode = plainNode(['Item'], { id: 'i1' }, '4:s:i1');
const owns = (from: string) => plainRelationship('OWNS', personNode(from), itemNode, { ownId: from === 'p1' ? 'o2' : 'o3' }, `5:s:${from}`);

/** The stored elements behind the permitted references: two persons who own one item, and a relationship between the persons. */
function stored(call: ExecuteCall): Promise<ExecuteOutcome> {
  const rows = (): readonly Record<string, unknown>[] => {
    switch (call.templateId) {
      case 'entity-load-many':
        return refsSchema.parse(call.parameters['refs']).map((ref, i) => ({ i, dup: false, n: ref.stableId === 'i1' ? itemNode : personNode(ref.stableId) }));
      case 'edge-load-many':
        return [{ i: 0, dup: false, r: owns('p1'), a: personNode('p1'), b: itemNode }];
      case 'aggregate-sample':
        return [{ a: personNode('p1'), b: personNode('p2'), sample: [{}] }];
      case 'aggregate-summary':
        return [{ members: 1, first: null, last: null }];
      case 'derived-edge-support':
        return [{ p: { $type: 'path', start: personNode('p1'), segments: [{ relationship: owns('p1'), end: itemNode }, { relationship: owns('p2'), end: personNode('p2') }] } }];
      default:
        return [];
    }
  };
  return Promise.resolve({ status: 'rows', rows: rows() });
}

/** No relationship is found; the entities asked for by reference are answered by the test app from the mapping. */
const nothing = (_call: ExecuteCall): Promise<ExecuteOutcome> => Promise.resolve({ status: 'rows', rows: [] });

const entity = (entityType: string, stableId: string) => ({ sourceId: 'demo', entityType, stableId });
const person = entity('person', 'p1');

const refsSchema = z.array(z.object({ stableId: z.string() }));

const request: ReadRefsRequest = {
  sourceId: 'demo',
  entities: [entity('vault', 'v1'), person, entity('item', 'i1')],
  edges: [
    { sourceId: 'demo', type: 'OWNS', from: 'person', to: 'vault', stableId: 'o1' },
    { sourceId: 'demo', type: 'OWNS', from: 'person', to: 'item', stableId: 'o2' },
  ],
  aggregates: [
    { sourceId: 'demo', aggregate: { type: 'OPENS', from: person, to: entity('vault', 'v1') } },
    { sourceId: 'demo', aggregate: { type: 'KNOWS', from: person, to: entity('person', 'p2') } },
  ],
  derived: [{ sourceId: 'demo', derived: { ruleId: 'through-vault', from: person, to: entity('person', 'p2') } }],
};

async function rig(hidden: Hidden, respond = nothing) {
  const app = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), respond });
  const read = () => app.app.inject({ method: 'POST', url: '/v1/graph/read-refs', payload: request });
  const statements = () => app.executor.calls.filter((call) => !call.templateId.startsWith('schema-')).map((call) => `${call.templateId}: ${call.cypher} ${JSON.stringify(call.parameters)}`);
  return { ...app, read, statements };
}

describe('a read by references for a person a type is hidden from', () => {
  it('asks nothing about a restricted reference and answers it as missing, in its place', async () => {
    const restricted = await rig({ entityTypes: ['vault'] });
    const response = await restricted.read();
    expect(response.statusCode).toBe(200);
    const { nodes, missing } = readRefsResponseSchema.parse(response.json());
    expect(nodes.map((node) => node.ref)).toEqual([person, entity('item', 'i1')]);
    expect(missing.entities).toEqual([entity('vault', 'v1')]);
    expect(missing.edges).toEqual([...request.edges, ...request.aggregates, ...request.derived]);
    const asked = restricted.statements().join('\n');
    expect(restricted.statements()).toHaveLength(4);
    expect(asked).not.toContain('v1');
    expect(asked).not.toContain('o1');
    // a node of a permitted type that also carries the hidden label is left out before the one with the ID is chosen
    expect(restricted.statements().filter((statement) => statement.startsWith('entity-load-many'))).toEqual([expect.stringContaining('AND NOT n:`Vault` RETURN n ORDER BY'), expect.stringContaining('AND NOT n:`Vault` RETURN n ORDER BY')]);
    expect(asked).not.toMatch(/derived-edge-support|OPENS/);
    await restricted.app.close();
  });

  it('asks for all of them for a person nothing is hidden from', async () => {
    const free = await rig({});
    await free.read();
    const asked = free.statements().join('\n');
    expect(asked).toContain('v1');
    expect(asked).toMatch(/derived-edge-support/);
    expect(asked).toContain('OPENS');
    await free.app.close();
  });

  it('resolves every form of permitted reference beside the restricted ones, in the order asked', async () => {
    const restricted = await rig({ entityTypes: ['vault'] }, stored);
    const mixed: ReadRefsRequest = { ...request, aggregates: [request.aggregates[0], request.aggregates[1]].flatMap((ref) => ref ?? []), derived: [...request.derived, { sourceId: 'demo', derived: { ruleId: 'through-item', from: person, to: entity('person', 'p2') } }] };
    const response = readRefsResponseSchema.parse((await restricted.app.inject({ method: 'POST', url: '/v1/graph/read-refs', payload: mixed })).json());
    expect(response.nodes.map((found) => found.ref)).toEqual([person, entity('item', 'i1')]);
    expect(response.edges.map((edge) => ['aggregate' in edge.ref ? 'aggregate' : 'derived' in edge.ref ? 'derived' : 'stored', edge.type])).toEqual([['stored', 'OWNS'], ['aggregate', 'KNOWS'], ['derived', 'through-item']]);
    expect(response.missing).toEqual({ entities: [entity('vault', 'v1')], edges: [request.edges[0], request.aggregates[0], request.derived[0]] });
    expect([...new Set(restricted.executor.calls.map((call) => call.templateId))]).toEqual(expect.arrayContaining(['entity-load-many', 'edge-load-many', 'aggregate-sample', 'aggregate-summary', 'derived-edge-support']));
    await restricted.app.close();
  });

  it.each([
    ['judges a keyed type the person may see as keyed', {}, [person]],
    ['judges a hidden keyed type as one the source does not declare', { entityTypes: ['vault'] }, [person, entity('vault', 'v1')]],
  ])('of an element read for an AI feature: it %s', async (_name, hidden, read) => {
    const keyed = hiddenMapping({ entities: [{ type: 'person', label: 'Person', stable_id: 'id' }, { type: 'member', label: 'Person', stable_id: 'memberId' }, { type: 'item', label: 'Item', stable_id: 'id' }, { type: 'vault', label: 'Vault', stable_id: 'id', pii: [{ property: 'id', class: 'phone' }] }], style_rules: [], demo_case: undefined });
    const access = createSourceAccess({ durableAudit: communitySeams().audit, mapping: keyed, seams: { policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), audit: communitySeams().audit }, declaredTypesOf: DECLARED, logger: { warn: () => undefined } });
    const asked: (readonly unknown[])[] = [];
    const shownReader: ShownReader = { read: (call) => (asked.push(call.entities), Promise.resolve({ nodes: [], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 })) };
    const elements = createSourceElementsReader({ shownReader, access, principal: LOCAL_IDENTITY.principal, traceId: 't', signal: new AbortController().signal });
    await elements({ sourceId: 'demo', mask: false }, { entities: [person, entity('vault', 'v1')], edges: [], aggregates: [], derived: [] });
    expect(asked).toEqual([read]);
  });

  it('answers a derived reference its read leaves out as missing, with no reason, beside one it answers', async () => {
    const respond = (call: ExecuteCall): Promise<ExecuteOutcome> => (call.templateId === 'derived-edge-support' && JSON.stringify(call.parameters).includes('p3') ? Promise.resolve({ status: 'rows', rows: [] }) : stored(call));
    const restricted = await rig({ entityTypes: ['vault'] }, respond);
    const rule = (to: string) => ({ sourceId: 'demo', derived: { ruleId: 'through-item', from: person, to: entity('person', to) } });
    const response = await restricted.app.inject({ method: 'POST', url: '/v1/graph/read-refs', payload: { sourceId: 'demo', derived: [rule('p2'), rule('p3')] } });
    const { edges, missing } = readRefsResponseSchema.parse(response.json());
    expect(edges.map((edge) => edge.ref)).toEqual([rule('p2')]);
    expect(missing).toEqual({ entities: [], edges: [rule('p3')] });
    await restricted.app.close();
  });
});
