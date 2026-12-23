import type { CapturedEdgeEvidence, StoredEdgeRef } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { parseMapping } from '../mapping/load.js';
import { principalFixture } from '../testing/principal-fixture.js';
import { TestExecutor, TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { plainNode, plainRelationship } from '../testing/normalize-fixtures.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { createReadRefsService } from './read-refs-service.js';
import { communityAccess } from '../testing/source-access.js';

const mapping = parseMapping(
  fileOf(
    baseSource({
      id: 'demo',
      entities: [
        { type: 'widget', label: 'Widget', stable_id: 'widgetId' },
        { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId' },
      ],
      relationships: [{ type: 'MADE_FROM', from: 'widget', to: 'gadget', stable_id: 'linkId', evidence: ['firstRecord', 'secondRecord'] }],
    }),
  ),
  'neburyx.yaml',
);
const [first] = mapping.sources;
if (first === undefined) throw new Error('the mapping has no source');
const indexes = onlineIndexesOf(first);

const widget = plainNode(['Widget'], { widgetId: 'W-1' }, '4:s:w');
const gadget = plainNode(['Gadget'], { gadgetId: 'GT-1' }, '4:s:g');
const ref = (id: string): StoredEdgeRef => ({ sourceId: 'demo', type: 'MADE_FROM', from: 'widget', to: 'gadget', stableId: id });

/** What each edge of the scripted source holds beside its ID: no record, two records, only a list (a value the evidence read cannot show), one record and one list. */
const PROPERTIES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  'L-none': {},
  'L-two': { firstRecord: 'rec-1', secondRecord: 'rec-2' },
  'L-unreadable': { firstRecord: ['a', 'b'] },
  'L-mixed': { firstRecord: 'rec-1', secondRecord: ['a'] },
};
const idsOf = (call: ExecuteCall): readonly string[] => (call.parameters['refs'] as readonly { readonly stableId: string }[]).map((entry) => entry.stableId);
const answer = (call: ExecuteCall): ExecuteOutcome =>
  call.templateId === 'edge-load-many'
    ? { status: 'rows', rows: idsOf(call).flatMap((id, i) => (PROPERTIES[id] === undefined ? [] : [{ i, dup: false, r: plainRelationship('MADE_FROM', widget, gadget, { linkId: id, ...PROPERTIES[id] }, `5:s:${id}`), a: widget, b: gadget }])) }
    : { status: 'rows', rows: [] };

function started() {
  const executor = new TestExecutor(withSchema(() => schemaAnswer(indexes), async (call) => answer(call)));
  const parts = testSourceGate(mapping, { executor, referenceKeys: TEST_REFERENCE_KEYS });
  const service = createReadRefsService({ gate: parts.gate, access: communityAccess(mapping), audit: { record: () => Promise.resolve() }, logger: { warn: () => undefined } });
  return { service, executor };
}
const call = (extra: object = {}) => ({ traceId: 'tr-1', principal: principalFixture, request: { sourceId: 'demo', entities: [], edges: Object.keys(PROPERTIES).map(ref), aggregates: [], derived: [] }, ...extra });

describe('the evidence state of each stored edge a read by references returns', () => {
  it('tells the state of each edge from the records of its own read: none, readable ones, only unreadable ones, and both', async () => {
    const { service } = started();
    const states: CapturedEdgeEvidence[] = [];
    await service.read(call({ evidenceStates: (state: CapturedEdgeEvidence) => void states.push(state) }));
    expect(states).toEqual([
      { ref: ref('L-none'), readable: 0, unreadableProperties: [] },
      { ref: ref('L-two'), readable: 2, unreadableProperties: [] },
      { ref: ref('L-unreadable'), readable: 0, unreadableProperties: ['firstRecord'] },
      { ref: ref('L-mixed'), readable: 1, unreadableProperties: ['secondRecord'] },
    ]);
  });

  it('makes the same reads and gives the same answer with and without the states asked for, and tells nothing for an edge the source no longer holds', async () => {
    const plain = started();
    const withStates = started();
    const states: CapturedEdgeEvidence[] = [];
    const asked = { ...call().request, edges: [...call().request.edges, ref('L-gone')] };
    const without = await plain.service.read(call({ request: asked }));
    const withIt = await withStates.service.read(call({ request: asked, evidenceStates: (state: CapturedEdgeEvidence) => void states.push(state) }));
    expect(withIt).toEqual(without);
    expect(withIt.missing.edges).toEqual([ref('L-gone')]);
    expect(withStates.executor.calls.map((entry) => entry.templateId)).toEqual(plain.executor.calls.map((entry) => entry.templateId));
    expect(withStates.executor.calls.length).toBe(plain.executor.calls.length);
    expect(states.map((state) => state.ref)).not.toContainEqual(ref('L-gone'));
    expect(JSON.stringify(withIt)).not.toContain('unreadableProperties');
  });
});
