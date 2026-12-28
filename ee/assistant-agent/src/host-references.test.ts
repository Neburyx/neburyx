import { describe, expect, it } from 'vitest';
import { INVESTIGATION, SOURCE, hostRig, node, reading } from './testing/host-rig.js';
import { resolveReferences } from './host-references.js';

const key = (id: string): string => JSON.stringify(['node', SOURCE, 'Item', id]);
const scope = { sourceId: SOURCE, investigationId: INVESTIGATION, mask: true };
const notFound = () => Promise.reject(Object.assign(new Error('x'), { code: 'NOT_FOUND' }));

describe('canvas references resolved through the gate', () => {
  it('resolves each reference through the investigation-scoped element read and hands over only what the gate resolved', async () => {
    const { request, calls } = hostRig();
    const out = await resolveReferences({ request, scope, keys: [key('a-1'), key('a-2')] });
    expect(out).toMatchObject({ status: 'resolved', resolved: [{ key: key('a-1'), kind: 'entity', masked: false }, { key: key('a-2'), kind: 'entity', masked: false }], notResolved: 0, reads: 1 });
    expect(calls.readElements[0]?.scope).toMatchObject({ investigationId: INVESTIGATION, sourceId: SOURCE, mask: true });
  });

  it('answers a missing element, one the gate refuses as not found (outside the investigation or not readable) and a reference to another source with the same outcome and wording', async () => {
    const missing = await resolveReferences({ request: hostRig({ reading: () => reading([]) }).request, scope, keys: [key('z-9')] });
    const denied = await resolveReferences({ request: hostRig({ reading: notFound }).request, scope, keys: [key('z-9')] });
    const foreign = await resolveReferences({ request: hostRig().request, scope, keys: [JSON.stringify(['node', 'other-source', 'Item', 'z-9'])] });
    const wording = (out: Awaited<ReturnType<typeof resolveReferences>>) => (out.status === 'refused' ? out : { status: out.status, resolved: out.resolved, notResolved: out.notResolved, notes: out.notes });
    for (const out of [denied, foreign]) expect(wording(out)).toEqual(wording(missing));
    expect(missing).toMatchObject({ status: 'failed', resolved: [], notResolved: 1, notes: [{ code: 'not-resolved', count: 1 }] });
  });

  it('resolves a masked element with its values marked masked and never with values', async () => {
    const { request } = hostRig({ reading: () => reading([node('a-1', true)]) });
    const out = await resolveReferences({ request, scope, keys: [key('a-1')] });
    expect(out).toMatchObject({ status: 'resolved', resolved: [{ key: key('a-1'), masked: true }] });
    expect(JSON.stringify(out)).not.toContain('Pat');
  });

  it('refuses a call that names more references than the bound before any read', async () => {
    const { request, calls } = hostRig();
    const keys = Array.from({ length: 4 }, (_, index) => key(`a-${index}`));
    expect(await resolveReferences({ request, scope, keys, maxReferences: 3 })).toEqual({ status: 'refused', code: 'too-many-references' });
    expect(calls.readElements).toHaveLength(0);
    expect(calls.checks).toEqual([]);
  });

  it('reads each distinct reference once, in one bounded gate call per chunk, and charges each call', async () => {
    const { request, calls } = hostRig();
    let charged = 0;
    const keys = [key('a-1'), key('a-1'), key('a-2'), key('a-3'), key('a-3')];
    const out = await resolveReferences({ request, scope, keys, chunk: 2, charge: () => (charged += 1) > 0 });
    expect(calls.readElements.map((call) => call.refs.entities.map((entity) => entity.stableId))).toEqual([['a-1', 'a-2'], ['a-3']]);
    expect(charged).toBe(2);
    expect(out).toMatchObject({ status: 'resolved', reads: 2 });
  });

  it('says which references were not resolved and why when the gate answers partly or fails, and does not guess', async () => {
    const { request } = hostRig({ reading: (refs) => reading(refs.entities.slice(0, 1).map((entity) => node(entity.stableId)), { unresolved: 1, omitted: true, notRetrieved: { quality: 'lowerBound', value: 3, scope: 'relationships' } }) });
    const partial = await resolveReferences({ request, scope, keys: [key('a-1'), key('a-2')] });
    expect(partial).toMatchObject({ status: 'partial', resolved: [{ key: key('a-1') }], notResolved: 1, notRetrieved: { quality: 'lowerBound', value: 3 } });
    const down = await resolveReferences({ request: hostRig({ reading: () => Promise.reject(Object.assign(new Error('x'), { code: 'SOURCE_UNAVAILABLE' })) }).request, scope, keys: [key('a-1')] });
    expect(down).toMatchObject({ status: 'failed', resolved: [], notes: [{ code: 'not-resolved', count: 1 }, { code: 'gate', gate: 'SOURCE_UNAVAILABLE' }] });
  });

  it('throws a failure of the type rules from the element read, so it is never a note about a reference', async () => {
    const { request } = hostRig({ reading: () => Promise.reject(Object.assign(new Error('x'), { rulesFailure: 'unread' })) });
    await expect(resolveReferences({ request, scope, keys: [key('a-1')] })).rejects.toHaveProperty('rulesFailure', 'unread');
  });

  it('stops with no further call when the turn can no longer pay for one', async () => {
    const { request, calls } = hostRig();
    const out = await resolveReferences({ request, scope, keys: [key('a-1'), key('a-2')], chunk: 1, charge: () => calls.readElements.length < 1 });
    expect(calls.readElements).toHaveLength(1);
    expect(out).toMatchObject({ status: 'partial', notResolved: 1 });
  });
});
