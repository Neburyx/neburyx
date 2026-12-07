import { parseAuditDetail, type AgentStepFinding } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { RUN_REFERENCES } from './host-dispatch.js';
import { createReadRecord } from './read-record.js';
import { viewKeysOf } from './read-record.js';
import { ELEMENT, SOURCE, hostRig, itemsSpec } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;
const asked = { callId: 'c', name: 'get_elements', args: { entities: [ELEMENT] } };
const INVENTED = { sourceId: SOURCE, entityType: 'Item', stableId: 'never-returned' };
const keyOf = (ref: typeof ELEMENT) => viewKeysOf({ entities: [ref], edges: [], aggregates: [], derived: [] })[0] as string;

/** The rig's read, whose result also cites an element the gate never returned to the step. */
const citingMore: typeof itemsSpec = {
  ...itemsSpec,
  toResult: (read, args) => {
    const result = itemsSpec.toResult(read, args);
    return !('citations' in result) ? result : { ...result, citations: [...result.citations, { kind: 'element' as const, ref: INVENTED }] };
  },
};

describe('a page admitted against the references the run has left', () => {
  it('is fetched when its keys fit exactly, and not fetched one key short, which stops the step with the run-references dimension and fetches nothing', async () => {
    const fits = hostRig({}, { referencesLeft: () => 3 }, 'ok', { spec: itemsSpec, keysPerPage: 3 });
    await fits.dispatch.run(asked, control());
    expect(fits.calls.readElements).toHaveLength(1);
    const short = hostRig({}, { referencesLeft: () => 2 }, 'ok', { spec: itemsSpec, keysPerPage: 3 });
    const answer = await short.dispatch.run(asked, control());
    expect(short.calls.readElements).toEqual([]);
    expect(answer.entry.limit).toBe(RUN_REFERENCES);
    expect(answer.entry.references).toEqual([]);
    expect(stepOf(short.events[0])?.cost?.reads ?? 0).toBe(0);
  });

  it('is not checked for a tool that declares no keys per page, nor when the dispatch has no references left to read', async () => {
    const undeclared = hostRig({}, { referencesLeft: () => 0 }, 'ok', { spec: itemsSpec });
    await undeclared.dispatch.run(asked, control());
    expect(undeclared.calls.readElements).toHaveLength(1);
    const unbounded = hostRig({}, {}, 'ok', { spec: itemsSpec, keysPerPage: 1_000 });
    await unbounded.dispatch.run(asked, control());
    expect(unbounded.calls.readElements).toHaveLength(1);
  });
});

describe('a checked record', () => {
  it('admits only the elements the gate returned to the step, never a citation the result adds', async () => {
    const checked = createReadRecord();
    await hostRig({}, { record: checked, checkedRecord: true }, 'ok', { spec: citingMore }).dispatch.run(asked, control());
    expect(checked.refs().entities).toEqual([ELEMENT]);
    // the same read on an unchecked record keeps every citation: the check is what drops it
    const open = createReadRecord();
    await hostRig({}, { record: open }, 'ok', { spec: citingMore }).dispatch.run(asked, control());
    expect(open.refs().entities).toEqual([ELEMENT, INVENTED]);
  });

  it('answers the step\'s references as its entry holds them', async () => {
    const answer = await hostRig({}, { record: createReadRecord(), checkedRecord: true }, 'ok', { spec: citingMore }).dispatch.run(asked, control());
    expect(answer.references).toEqual(answer.entry.references);
    expect(answer.references).toContain(keyOf(ELEMENT));
    expect(answer.references).not.toContain(keyOf(INVENTED));
  });
});

describe('the findings of a step', () => {
  const finding = (references: readonly string[], over: Partial<AgentStepFinding> = {}): AgentStepFinding => ({ kind: 'group', references: [...references], partial: false, notDone: [], size: { quality: 'exact', value: references.length }, ...over });

  it('keep only the references of the step, and a finding left with none, or not of the contract, is dropped', async () => {
    const given = (): AgentStepFinding[] => [finding([keyOf(ELEMENT), keyOf(INVENTED)]), finding([keyOf(INVENTED)]), { ...finding([keyOf(ELEMENT)]), kind: 'invented-kind' } as unknown as AgentStepFinding];
    const answer = await hostRig({}, {}, 'ok', { spec: itemsSpec, findings: given }).dispatch.run(asked, control());
    expect(answer.findings).toEqual([finding([keyOf(ELEMENT)], { size: { quality: 'exact', value: 2 } })]);
  });

  it('are none for a refused step and for a tool that gives none', async () => {
    const refused = await hostRig({}, { referencesLeft: () => 0 }, 'ok', { spec: itemsSpec, keysPerPage: 1, findings: () => [finding([keyOf(ELEMENT)])] }).dispatch.run(asked, control());
    expect(refused.findings).toEqual([]);
    const none = await hostRig({}, {}, 'ok', { spec: itemsSpec }).dispatch.run(asked, control());
    expect(none.findings).toEqual([]);
  });
});
