import { MAX_READ_REFS } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import { AppError, RequestCancelled } from '../errors.js';
import type { ShownReader } from '../exports/shown-reader.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { wholeViewsOf } from '../testing/source-access.js';
import { createSourceAccess, type SourceAccess } from '../investigations/source-access.js';
import { createElementsReader, createInvestigationIdentity, createSourceElementsReader } from './elements-reader.js';

const principal = { id: 'p', displayName: 'P', role: 'investigator' } as Principal;
/** A source with a plain type and a keyed one (its stable ID is also a personal field). */
const MAPPING = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }, { type: 'phone', label: 'Handle', stable_id: 'number', pii: [{ property: 'number', class: 'phone' }] }], relationships: [] })), 'neburyx.yaml');
const ref = (id: string) => ({ sourceId: 'demo', entityType: 'widget', stableId: id });
const investigations = (state: 'available' | 'repointed' = 'available', sourceId = 'demo') => ({ stored: async () => ({ investigation: { id: 'i', sourceId, sourceState: state } }) as never });
const EXACT = { value: 0, quality: 'exact', scope: 'coverage' } as const;
const refs = { entities: [ref('W-1')], edges: [], aggregates: [], derived: [] };
const scope = { investigationId: 'i', sourceId: 'demo', mask: true };
const reader = (read: ShownReader['read']) => ({ read });
const access = (counts: unknown[] = []) => ({
  require: (call: unknown) => (counts.push(call), Promise.resolve('none')),
  requireView: (call: Parameters<SourceAccess['requireView']>[0]) => {
    if (call.rate === 'count') counts.push(call);
    return wholeViewsOf(MAPPING).requireView(call);
  },
});

describe('the reader of the elements of a view', () => {
  it('counts the click once against the rate of the person on the source, before it reads', async () => {
    const counted: unknown[] = [];
    const shownReader = reader(async () => ({ nodes: [], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: EXACT, uncounted: 0 }));
    const read = createElementsReader({ mapping: MAPPING, shownReader, investigations: investigations(), access: access(counted), principal, traceId: 't', signal: new AbortController().signal });
    await read(scope, refs);
    expect(counted).toMatchObject([{ sourceId: 'demo', rate: 'count', principal }]);
  });

  it('reads through the shown reader of the exports with the mask of the request, and answers what it gave', async () => {
    const calls: unknown[] = [];
    const shownReader = reader(async (call) => (calls.push(call), { nodes: [], edges: [], omitted: true, unresolved: true, unresolvedCount: 2, maskedFields: 0, notRetrieved: { value: 148, quality: 'lowerBound', scope: 'coverage' }, uncounted: 25 }));
    const read = createElementsReader({ mapping: MAPPING, shownReader, investigations: investigations(), access: access(), principal, traceId: 't', signal: new AbortController().signal });
    expect(await read(scope, refs)).toEqual({ nodes: [], edges: [], unresolved: 2, omitted: true, notRetrieved: { value: 148, quality: 'lowerBound', scope: 'coverage' }, uncounted: 25, readUnder: { policyVersion: 'none', hiddenTypes: undefined, typeDescriptions: expect.anything() as unknown } });
    // every batch of the reading is held to the one decision, its version included
    expect(calls).toMatchObject([{ traceId: 't', principal, sourceId: 'demo', mask: true, entities: refs.entities, edges: [], aggregates: [], derived: [], plannedFrom: { mask: true, policyVersion: 'none' } }]);
  });

  it('reads nothing for a person with no grant on the source, by the check of the source alone', async () => {
    let reads = 0;
    // stands in for the gate and answers whatever it is asked, so that only the check of the source can refuse
    const shownReader = reader(async () => (reads += 1, { nodes: [], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: EXACT, uncounted: 0 }));
    const seams = { ...communitySeams(), policy: createRolePolicy() };
    const real = createSourceAccess({ durableAudit: seams.audit, mapping: MAPPING, seams, logger: { warn: () => undefined } });
    const grantless = { ...principal, grantsVersion: 1, grants: [] } as Principal;
    const read = createElementsReader({ mapping: MAPPING, shownReader, investigations: investigations(), access: real, principal: grantless, traceId: 't', signal: new AbortController().signal });
    const answered = await read(scope, refs).then(() => 'read', (error: unknown) => (error as AppError).code);
    expect(answered).toBe('NOT_FOUND');
    expect(reads).toBe(0);
  });

  it('refuses a source that was re-pointed before it reads anything', async () => {
    let reads = 0;
    const shownReader = reader(async () => (reads += 1, { nodes: [], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: EXACT, uncounted: 0 }));
    const read = createElementsReader({ mapping: MAPPING, shownReader, investigations: investigations('repointed'), access: access(), principal, traceId: 't', signal: new AbortController().signal });
    await expect(read(scope, refs)).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'source-changed', sourceState: 'repointed' } });
    expect(reads).toBe(0);
  });

  it('refuses an investigation that is for another source before it reads anything', async () => {
    let reads = 0;
    const shownReader = reader(async () => (reads += 1, { nodes: [], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: EXACT, uncounted: 0 }));
    const read = createElementsReader({ mapping: MAPPING, shownReader, investigations: investigations('available', 'other'), access: access(), principal, traceId: 't', signal: new AbortController().signal });
    await expect(read(scope, refs)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(reads).toBe(0);
  });

  it('passes on the error of the shown reader as it is, a budget error and the cancellation of the client among them', async () => {
    const controller = new AbortController();
    const read = createElementsReader({ mapping: MAPPING, shownReader: reader(() => Promise.reject(new RequestCancelled())), investigations: investigations(), access: access(), principal, traceId: 't', signal: controller.signal });
    await expect(read(scope, refs)).rejects.toBeInstanceOf(RequestCancelled);
  });

  it('gives the shown reader a signal that aborts with the signal of the scope as well as with the request', async () => {
    const seen: AbortSignal[] = [];
    const shownReader = reader(async (call) => (call.signal === undefined ? undefined : seen.push(call.signal), { nodes: [], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: EXACT, uncounted: 0 }));
    const own = new AbortController();
    const turn = new AbortController();
    const read = createElementsReader({ mapping: MAPPING, shownReader, investigations: investigations(), access: access(), principal, traceId: 't', signal: own.signal });
    await read({ ...scope, signal: turn.signal }, refs);
    await read(scope, refs);
    expect(seen.map((signal) => signal.aborted)).toEqual([false, false]);
    turn.abort();
    expect(seen.map((signal) => signal.aborted)).toEqual([true, false]);
    own.abort();
    expect(seen.map((signal) => signal.aborted)).toEqual([true, true]);
  });
});

describe('the reader of the elements of a source', () => {
  const source = { sourceId: 'demo', mask: false };
  const none = { nodes: [], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: EXACT, uncounted: 0 };
  const build = (shownReader: ShownReader, counted: unknown[] = []) => createSourceElementsReader({ shownReader, access: access(counted), principal, traceId: 't', signal: new AbortController().signal });

  it('reads through the same shown reader with the mask of the scope and no investigation, counts the call once against the rate of the person, under the action of the read by references', async () => {
    const calls: unknown[] = [];
    const counted: unknown[] = [];
    const read = build(reader(async (call) => (calls.push(call), none)), counted);
    await read({ sourceId: 'demo', mask: true }, refs);
    expect(counted).toMatchObject([{ sourceId: 'demo', rate: 'count', auditAction: 'graph.read_refs', principal }]);
    expect(calls).toMatchObject([{ sourceId: 'demo', mask: true, entities: refs.entities }]);
  });

  it('passes the refusal for an event that could not be stored on as it is, so no node reaches the caller that asked for the elements of a view or of a source', async () => {
    const failing = reader(() => Promise.reject(new AppError('AUDIT_UNAVAILABLE')));
    const view = createElementsReader({ mapping: MAPPING, shownReader: failing, investigations: investigations(), access: access(), principal, traceId: 't', signal: new AbortController().signal });
    await expect(view(scope, refs)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    const bySource = build(failing, []);
    await expect(bySource({ sourceId: 'demo', mask: true }, refs)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });

  it('gives back what the shown reader gave: the references that did not resolve and the flag that something was left out, as the reader of a view does', async () => {
    const read = build(reader(async () => ({ ...none, omitted: true, unresolved: true, unresolvedCount: 2 })));
    expect(await read(source, refs)).toMatchObject({ unresolved: 2, omitted: true });
  });

  it('reads nothing and counts nothing when a kind holds more references than a read takes, and reads when it holds exactly that many', async () => {
    let reads = 0;
    const counted: unknown[] = [];
    const read = build(reader(async () => (reads += 1, none)), counted);
    const many = (count: number) => ({ entities: Array.from({ length: count }, (_unused, index) => ref(`W-${index}`)), edges: [], aggregates: [], derived: [] });
    await read(source, many(MAX_READ_REFS));
    expect(reads).toBe(1);
    await expect(read(source, many(MAX_READ_REFS + 1))).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(reads).toBe(1);
    expect(counted).toHaveLength(1);
  });

  it('passes on the refusal of a source the person may not read, and the error of the shown reader, as they are', async () => {
    const denied = createSourceElementsReader({ shownReader: reader(async () => none), access: { require: async () => Promise.reject(new AppError('NOT_FOUND')), requireView: async () => Promise.reject(new AppError('NOT_FOUND')) }, principal, traceId: 't', signal: new AbortController().signal });
    await expect(denied(source, refs)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const cancelled = build(reader(() => Promise.reject(new RequestCancelled())));
    await expect(cancelled(source, refs)).rejects.toBeInstanceOf(RequestCancelled);
  });

  it('leaves the references of a keyed type out of the read, since a typed value cannot stand for its token, and says something was left out', async () => {
    const calls: { entities: unknown }[] = [];
    const read = build(reader(async (call) => (calls.push({ entities: call.entities }), none)));
    const phone = { sourceId: 'demo', entityType: 'phone', stableId: '+1 555 0100' };
    const answer = await read(source, { entities: [ref('W-1'), phone], edges: [], aggregates: [], derived: [] });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.entities).toEqual([ref('W-1')]);
    expect(answer).toMatchObject({ omitted: true, unresolved: 1 });
    const only = await read(source, { entities: [phone], edges: [], aggregates: [], derived: [] });
    expect(calls).toHaveLength(1);
    expect(only).toMatchObject({ omitted: true, unresolved: 1, nodes: [] });
  });
});

describe('the action a refused read of elements is recorded under', () => {
  const asking = (asked: string[]) => ({
    require: async (call: Parameters<SourceAccess['requireView']>[0]) => (asked.push(call.auditAction ?? ''), Promise.reject(new AppError('NOT_FOUND'))),
    requireView: async (call: Parameters<SourceAccess['requireView']>[0]) => (asked.push(call.auditAction ?? ''), Promise.reject(new AppError('NOT_FOUND'))),
  });
  const shownReader = reader(async () => Promise.reject(new Error('nothing is read for a refused source')));

  it.each([
    ['the route’s own where it names one', 'screening.read', 'screening.read'],
    ['that of the read by references where it names none', undefined, 'graph.read_refs'],
  ])('is %s, for the elements of a view and for those of a source', async (_name, auditAction, recorded) => {
    const asked: string[] = [];
    const deps = { shownReader, access: asking(asked), principal, traceId: 't', signal: new AbortController().signal, ...(auditAction === undefined ? {} : { auditAction }) };
    await expect(createElementsReader({ ...deps, mapping: MAPPING, investigations: investigations() })(scope, refs)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(createSourceElementsReader(deps)({ sourceId: 'demo', mask: false }, refs)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(new Set(asked)).toEqual(new Set([recorded]));
    expect(asked.length).toBeGreaterThanOrEqual(2);
  });
});

describe('the identity of the source of an investigation', () => {
  const identity = (state: 'available' | 'repointed' = 'available', sourceId = 'demo') => createInvestigationIdentity({ investigations: investigations(state, sourceId), principal, sourceIdentityHash: (id) => `hash-of-${id}` });

  it('gives the identity the application holds for the source of an investigation that is the caller\'s', async () => {
    expect(await identity()('i', 'demo')).toBe('hash-of-demo');
  });

  it('refuses a re-pointed source and an investigation of another source as every reader of an investigation does', async () => {
    await expect(identity('repointed')('i', 'demo')).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'source-changed' } });
    await expect(identity('available', 'other')('i', 'demo')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
