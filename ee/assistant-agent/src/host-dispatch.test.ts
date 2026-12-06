import { parseAuditDetail } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { ELEMENT, INVESTIGATION, PERSON, SOURCE, hostRig, keysTool, node } from './testing/host-rig.js';
import { UNKNOWN_TOOL_TEXT } from './host-dispatch.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const call = (name: string, args: Record<string, unknown>) => ({ callId: 'model-call-7', name, args });
const valid = { entities: [ELEMENT], relationships: [] };
const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;

describe('the host binds the scope of every read', () => {
  it('reads with the actor, investigation, source and mask of the request, through the registered operation only', async () => {
    const { dispatch, calls, events } = hostRig();
    const text = await dispatch.dispatch(call('get_elements', valid), control());
    expect(JSON.parse(text).status).toBe('ok');
    expect(calls.checks).toEqual(['source', 'investigation']);
    expect(calls.readElements).toHaveLength(1);
    expect(calls.readElements[0]?.scope).toMatchObject({ investigationId: INVESTIGATION, sourceId: SOURCE, mask: true });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorId: PERSON, sourceId: SOURCE, investigationId: INVESTIGATION, action: 'assistant.turn.step' });
  });

  it.each(['actor', 'investigationId', 'sourceId', 'mask', 'query'])('refuses a call that names %s and reads nothing', async (field) => {
    const { dispatch, calls, events } = hostRig();
    const text = await dispatch.dispatch(call('get_elements', { ...valid, [field]: 'x' }), control());
    expect(JSON.parse(text)).toEqual({ status: 'failed', code: 'invalid-arguments' });
    expect(calls.readElements).toHaveLength(0);
    expect(calls.checks).toEqual([]);
    expect(stepOf(events[0])).toMatchObject({ outcome: 'invalid-arguments', fields: [field] });
  });

  it.each([
    ['a string where a list is typed', { entities: 'a-1', relationships: [] }],
    ['a number in a reference', { entities: [{ ...ELEMENT, stableId: 7 }], relationships: [] }],
    ['a missing required field', { relationships: [] }],
  ])('refuses %s before any read', async (_name, args) => {
    const { dispatch, calls, events } = hostRig();
    const text = await dispatch.dispatch(call('get_elements', args), control());
    expect(JSON.parse(text)).toEqual({ status: 'failed', code: 'invalid-arguments' });
    expect(calls.readElements).toHaveLength(0);
    expect(calls.checks).toEqual([]);
    expect(stepOf(events[0])).toMatchObject({ outcome: 'invalid-arguments' });
  });

  it('refuses a source the caller may not read with no source read, and the same way for one that does not exist', async () => {
    const notFound = () => Promise.reject(Object.assign(new Error('x'), { code: 'NOT_FOUND' }));
    const denied = hostRig({ sourceReadable: notFound });
    const missing = hostRig({ investigationReadable: notFound });
    const a = await denied.dispatch.dispatch(call('get_elements', valid), control());
    const b = await missing.dispatch.dispatch(call('get_elements', valid), control());
    expect(denied.calls.readElements).toHaveLength(0);
    expect(missing.calls.readElements).toHaveLength(0);
    expect(JSON.parse(a)).toEqual(JSON.parse(b));
    expect(JSON.parse(a).status).toBe('refused');
  });

  it('records a step the gate denied as denied, with no operation read and a zero cost', async () => {
    const notFound = () => Promise.reject(Object.assign(new Error('x'), { code: 'NOT_FOUND' }));
    const { dispatch, events } = hostRig({ sourceReadable: notFound });
    await dispatch.dispatch(call('get_elements', valid), control());
    expect(stepOf(events[0])).toMatchObject({ outcome: 'denied', cost: { reads: 0, pages: 0, rows: 0 } });
    expect(stepOf(events[0])?.operation).toBeUndefined();
  });

  it('records a field the model invented as `field`, never as the text it chose, and a forged scope field by its fixed name', async () => {
    const { dispatch, events } = hostRig();
    await dispatch.dispatch(call('get_elements', { ...valid, 'a-1': 1, mask: false }), control());
    expect(stepOf(events[0])).toMatchObject({ outcome: 'invalid-arguments', fields: expect.arrayContaining(['field', 'mask']) });
    expect(JSON.stringify(events[0])).not.toContain('a-1');
  });

  it('answers a tool that was not offered with a fixed text and one event', async () => {
    const { dispatch, calls, events } = hostRig();
    expect(await dispatch.dispatch(call('run_cypher', { query: 'MATCH (n) RETURN n' }), control())).toBe(UNKNOWN_TOOL_TEXT);
    expect(calls.readElements).toHaveLength(0);
    expect(stepOf(events[0])).toMatchObject({ outcome: 'not-offered', tool: 'unknown', dispatchId: 'none' });
    expect(stepOf(events[0])?.kind).toBeUndefined();
  });
});

describe('the step and dispatch IDs belong to the host', () => {
  it('mints a step ID per step, never the model call ID, and gives one dispatch ID per tool', async () => {
    const { dispatch, events } = hostRig();
    await dispatch.dispatch(call('get_elements', valid), control());
    await dispatch.dispatch(call('get_elements', valid), control());
    const steps = events.map((event) => stepOf(event));
    expect(steps.map((step) => step?.stepId)).toEqual(['id-1', 'id-2']);
    expect(new Set(steps.map((step) => step?.dispatchId)).size).toBe(1);
    expect(steps.map((step) => step?.stepId)).not.toContain('model-call-7');
    expect(steps.map((step) => step?.dispatchId)).not.toContain('model-call-7');
  });
});

describe('references are resolved by the host before a tool runs', () => {
  const key = (id: string): string => JSON.stringify(['node', SOURCE, 'Item', id]);
  const withTool = (over: { readonly maxReferences?: number; readonly chunk?: number } = {}) => {
    const seen: Record<string, unknown>[] = [];
    const rig = hostRig();
    rig.dispatch.addTool({ ...keysTool(seen), references: { argument: 'keys', ...over } });
    return { ...rig, seen };
  };

  it('hands the tool only the keys the gate resolved, and says how many were not', async () => {
    const { dispatch, seen, calls } = withTool();
    const text = await dispatch.dispatch(call('count_keys', { keys: [key('a-1'), JSON.stringify(['node', 'other', 'Item', 'a-2'])] }), control());
    expect(seen).toEqual([{ keys: [key('a-1')] }]);
    expect(calls.readElements).toHaveLength(1);
    expect(text).toContain('Not resolved: 1');
  });

  it('gives the step entry only the keys the gate resolved, and a refused call a zero cost and no references', async () => {
    const { dispatch } = withTool();
    const done = await dispatch.run(call('count_keys', { keys: [key('a-1'), JSON.stringify(['node', 'other', 'Item', 'a-2'])] }), control());
    expect(done.entry.references).toEqual([key('a-1')]);
    expect(done.entry.kind).toBe('analysis');
    const refused = await dispatch.run(call('no_such_tool', {}), control());
    expect(refused.entry).toEqual({ tool: 'unknown', kind: undefined, coverage: [], cost: { reads: 0, pages: 0, rows: 0, timeMs: 0 }, references: [] });
    const invalid = await dispatch.run(call('count_keys', { keys: 7 }), control());
    expect(invalid.entry).toMatchObject({ kind: 'analysis', references: [], cost: { reads: 0, pages: 0, rows: 0 } });
  });

  it('tells the model what the gate left out of a partial reference read, with its count label', async () => {
    const { dispatch } = hostRig({ reading: (refs) => ({ nodes: refs.entities.map((entity) => node(entity.stableId)), edges: [], unresolved: 0, omitted: true, notRetrieved: { quality: 'lowerBound', value: 9, scope: 'not-retrieved' }, uncounted: 0 }) });
    const seen: Record<string, unknown>[] = [];
    dispatch.addTool({ ...keysTool(seen), references: { argument: 'keys' } });
    const text = await dispatch.dispatch(call('count_keys', { keys: [key('a-1')] }), control());
    expect(text).toContain('The reference reads are partial: what was not retrieved is lowerBound (9), never none.');
  });

  it('stops the reference reads when the turn deadline passes', async () => {
    const deadline = new AbortController();
    const { dispatch } = hostRig({ reading: () => new Promise(() => undefined) }, { deadline: deadline.signal });
    dispatch.addTool({ ...keysTool(), references: { argument: 'keys' } });
    const running = dispatch.dispatch(call('count_keys', { keys: [key('a-1')] }), control());
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
    deadline.abort(new Error('deadline'));
    await expect(running).rejects.toThrow('deadline');
  });

  it('does not run the tool when no reference resolved, and refuses more references than the bound before any read', async () => {
    const none = withTool();
    expect(JSON.parse(await none.dispatch.dispatch(call('count_keys', { keys: [JSON.stringify(['node', 'other', 'Item', 'a-2'])] }), control()))).toEqual({ status: 'refused', code: 'references-not-resolved' });
    expect(none.seen).toEqual([]);
    const many = withTool({ maxReferences: 2 });
    expect(JSON.parse(await many.dispatch.dispatch(call('count_keys', { keys: [key('a-1'), key('a-2'), key('a-3')] }), control()))).toEqual({ status: 'refused', code: 'references-refused' });
    expect(many.seen).toEqual([]);
    expect(many.calls.readElements).toHaveLength(0);
  });
});

describe('the slot of an input read of an analysis', () => {
  it('is held until released, freed once whatever the number of releases, and charged to the turn\'s reads', () => {
    const { dispatch } = hostRig();
    const first = dispatch.admitInputRead();
    expect(first).toBeDefined();
    expect(dispatch.admitInputRead()).toBeUndefined();
    expect(dispatch.counts()).toMatchObject({ reads: 1 });
    first?.();
    first?.();
    const second = dispatch.admitInputRead();
    expect(second).toBeDefined();
    expect(dispatch.admitInputRead()).toBeUndefined();
    second?.();
    expect(dispatch.admitInputRead()).toBeDefined();
  });

  it('is refused with the read ceiling named when the turn has no read left, and holds no slot then', () => {
    const { dispatch } = hostRig({}, { ceilings: { steps: 4, reads: 1, pages: 5, concurrentReads: 1, references: 100, hops: 4 } });
    dispatch.admitInputRead()?.();
    expect(dispatch.admitInputRead()).toBeUndefined();
    expect(dispatch.admitRead()).toBe(false);
  });
});
