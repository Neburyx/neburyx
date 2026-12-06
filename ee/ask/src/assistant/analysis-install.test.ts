import { parseAuditDetail, type AnalysisRoles } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { SHAPES, analysisRig, link, node, prop, rolesOf } from '../testing/analysis-rig.js';
import { readAnalysisInput } from './analysis-input.js';
import { EDGE_ROLE } from './projection/roles.js';

const NONE: AnalysisRoles = { actors: [], identifiers: [], relationships: [], intermediaries: [] };
const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;

describe.each(SHAPES)('the analysis tools a source is offered on a dispatch, $name', (s) => {
  const ring = () => {
    const nodes = ['a', 'b', 'c'].map((id) => node(s.party, id));
    return { nodes, edges: nodes.map((from, index) => link(s.plainRel, from, nodes[(index + 1) % 3] as (typeof nodes)[number], `e${index}`)) };
  };
  const offered = (rig: ReturnType<typeof analysisRig>) => rig.dispatch.offers().map((offer) => offer.name).sort();
  const timed: AnalysisRoles = { ...NONE, relationships: [{ type: s.rel, valueProperty: s.amount, timeProperty: s.when, hasTime: true }] };
  const identified: AnalysisRoles = { ...NONE, actors: [s.party], identifiers: [{ entityType: s.ident, valueProperty: s.number }] };

  it('offers each source the tools its own roles allow and no others', () => {
    const shape = ['find_cycles', 'rank_and_group'];
    expect(offered(analysisRig({ ...ring(), roles: rolesOf(s), analysisRoles: NONE }))).toEqual(shape);
    expect(offered(analysisRig({ ...ring(), roles: rolesOf(s), analysisRoles: timed }))).toEqual([...shape, 'flow_summary'].sort());
    expect(offered(analysisRig({ ...ring(), roles: rolesOf(s), analysisRoles: identified }))).toEqual([...shape, 'shared_identifiers'].sort());
    expect(offered(analysisRig({ ...ring(), roles: rolesOf(s) }))).toEqual([...shape, 'flow_summary', 'shared_identifiers'].sort());
  });

  it('answers a call by name to a tool the source is not offered with one not-offered event, no read, no input and no run', async () => {
    const calls: string[] = [];
    const rig = analysisRig({ ...ring(), roles: rolesOf(s), analysisRoles: NONE, runner: { run: async (request) => (calls.push(request.algorithm), Promise.reject(new Error('no run'))) } });
    for (const name of ['flow_summary', 'shared_identifiers']) {
      const { text } = await rig.call(name, {});
      expect(text).toBe('This tool is not available now.');
    }
    expect(rig.events).toHaveLength(2);
    for (const event of rig.events) expect(stepOf(event)).toMatchObject({ tool: 'unknown', outcome: 'not-offered', cost: { reads: 0, pages: 0, rows: 0, timeMs: 0 } });
    expect(rig.reads).toHaveLength(0);
    expect(rig.inputs).toHaveLength(0);
    expect(calls).toEqual([]);
    expect(rig.dispatch.counts().reads).toBe(0);
  });

  it('offers a tool on the next request after the mapping reloads to give its roles, and not on the request in flight', () => {
    const before = analysisRig({ ...ring(), roles: rolesOf(s), analysisRoles: NONE });
    const after = analysisRig({ ...ring(), roles: rolesOf(s), analysisRoles: timed });
    expect(offered(before)).not.toContain('flow_summary');
    expect(offered(after)).toContain('flow_summary');
    expect(offered(before)).not.toContain('flow_summary');
  });

  it('shares the turn\'s read record with the input read and charges every gate read to the dispatch\'s ceilings', async () => {
    const rig = analysisRig({ ...ring(), roles: rolesOf(s) });
    await rig.call('find_cycles', {});
    expect(rig.reads).toHaveLength(1);
    expect(rig.dispatch.counts().reads).toBe(1);
    expect(rig.record.refs().entities).toHaveLength(3);
    expect(rig.reads[0]?.entities).toHaveLength(3);
  });

  it('reads the references of the record and no other, in one call for the fixture\'s three entities', async () => {
    const rig = analysisRig({ ...ring(), roles: rolesOf(s) });
    await rig.call('find_cycles', {});
    expect(rig.reads.map((refs) => refs.entities.map((ref) => ref.stableId).sort())).toEqual([['a', 'b', 'c']]);
    expect(rig.reads.map((refs) => refs.edges.length)).toEqual([3]);
  });

  it('reads each chunk of a larger record with the bound source, investigation and mask and the dispatch\'s signal, asks for no more than the chunk and charges one read for each call', async () => {
    const nodes = Array.from({ length: 250 }, (_, index) => node(s.party, `big${index}`));
    const rig = analysisRig({ nodes, edges: [], roles: rolesOf(s) });
    await rig.call('find_cycles', {});
    expect(rig.reads.map((refs) => refs.entities.length)).toEqual([100, 100, 50]);
    expect(new Set(rig.reads.flatMap((refs) => refs.entities.map((ref) => ref.stableId))).size).toBe(250);
    for (const scope of rig.scopes) expect(scope).toMatchObject({ sourceId: 'src', investigationId: 'inv', mask: false, signal: rig.dispatch.signal });
    expect(rig.dispatch.counts().reads).toBe(3);
    expect(stepOf(rig.events[0])).toMatchObject({ cost: { reads: 0, pages: 0, rows: 0 } });
    expect(stepOf(rig.events[0])?.parameters).toEqual(expect.arrayContaining([{ name: 'inputReads', count: 3, quality: 'exact' }]));
  });

  it('stops the input at the turn\'s read ceiling: the reads that could not be charged are counted as unread and the sentence says so', async () => {
    const nodes = Array.from({ length: 250 }, (_, index) => node(s.party, `big${index}`));
    const rig = analysisRig({ nodes, edges: [], roles: rolesOf(s) });
    for (let spent = 0; spent < 398; spent += 1) rig.dispatch.admitRead();
    const { text } = await rig.call('find_cycles', {});
    expect(rig.reads).toHaveLength(2);
    expect(rig.dispatch.counts().reads).toBe(400);
    expect(text).toContain('50 references were not asked for');
    expect(stepOf(rig.events[0])?.parameters).toEqual(expect.arrayContaining([{ name: 'unreadReferences', count: 50, quality: 'exact' }]));
  });
});

describe.each(SHAPES)('a link through a timed intermediary with no amount property, $name', (s) => {
  it('is projected with the value role the offer relies on, and no amount', async () => {
    const middle = `${s.party}_m`;
    const far = node(s.party, 'far');
    const near = node(s.party, 'near');
    const via = node(middle, 'via', [prop(s.when, '2026-03-01T10:00:00Z', 'dateTime')]);
    const roles = { ...rolesOf(s), intermediaries: [{ entityType: middle, firstLeg: `${s.rel}_in`, secondLeg: `${s.rel}_out`, timeProperty: s.when }] };
    const edges = [link(`${s.rel}_in`, far, via, 'leg1'), link(`${s.rel}_out`, via, near, 'leg2')];
    const request = { principalId: 'p', principalRole: 'investigator', traceId: 't', signal: new AbortController().signal, readElements: async () => ({ nodes: [far, near, via], edges, unresolved: 0, omitted: false, notRetrieved: { quality: 'exact' as const, value: 0, scope: 'page' }, uncounted: 0 }) };
    const keys = [far, near, via].map((entity) => JSON.stringify(['node', 'src', entity.ref.entityType, entity.ref.stableId]));
    const input = await readAnalysisInput({ request: request as never, scope: { sourceId: 'src', investigationId: 'inv', mask: false }, viewKeys: keys, roles, limits: { maxElements: 100, maxEdges: 100 }, charge: () => true });
    if (input.status !== 'ok') throw new Error('not ok');
    const [only] = input.projection.edges;
    expect(input.projection.edges).toHaveLength(1);
    expect(only).toMatchObject({ role: EDGE_ROLE, observedAt: '2026-03-01T10:00:00Z' });
    expect(Object.keys(only ?? {}).sort()).toEqual(['direction', 'from', 'observedAt', 'ref', 'role', 'to', 'values']);
    expect((only?.values ?? []).map((entry) => ('dataClass' in entry ? entry.dataClass : entry.state))).toEqual(['dateTime']);
  });
});
