import { MAX_READ_REFS, type ReadRefsRequest, type ReadRefsResponse } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient, ApiResult } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { edge, node } from '../state/test-data.js';
import { contentOf } from '../access/gate.js';
import { createClientState } from '../state/client-state.js';
import { answerOfFailure, readCited, readElement, readLeads, readLeadsDisplay, type LeadsTarget } from './leads-read.js';
import { entityKey, leadOf, relationshipKey, resultOf, RUN_ID, SOURCE } from './leads-test-kit.js';

const REQUEST: LeadsTarget = { investigationId: 'inv-1', runId: RUN_ID, sourceId: SOURCE, mask: false };
const STATE = createClientState();
const ok = <T>(value: T): ApiResult<T> => ({ ok: true, value });
const failureOf = (code: string, details?: Record<string, unknown>) => ({ code, message: 'no', retryable: false, traceId: 't', ...(details === undefined ? {} : { details }) }) as never;
const refused = (code: string) => ({ ok: false, failure: failureOf(code) }) as never;
const unreachable = { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } as const;

/** A read by references that returns every entity and relationship it is asked for, except those named missing. */
function readsAll(missing: ReadonlySet<string> = new Set()) {
  return vi.fn<ApiClient['readRefs']>(async (request: ReadRefsRequest) => {
    const nodes = request.entities.filter((ref) => !missing.has(ref.stableId)).map((ref) => node(SOURCE, ref.stableId));
    const edges = request.edges.filter((ref) => 'stableId' in ref && !missing.has(ref.stableId)).map((ref) => edge(SOURCE, ref.stableId, ref.from === 'type-a' ? 'e-1' : ref.from, 'e-2'));
    return ok<ReadRefsResponse>({ nodes, edges, missing: { entities: [], edges: [] } });
  });
}

describe('the answers of the result route', () => {
  it('tells each stable answer apart, and turns none into a raw error', () => {
    expect(answerOfFailure(failureOf('NOT_FOUND'))).toEqual({ kind: 'not-found' });
    expect(answerOfFailure(failureOf('CONFLICT', { reason: 'record-no-longer-valid' }))).toEqual({ kind: 'no-longer-valid' });
    expect(answerOfFailure(failureOf('CONFLICT', { reason: 'run-in-progress' }))).toEqual({ kind: 'could-not-read' });
    for (const code of ['SOURCE_UNAVAILABLE', 'SOURCE_BUSY', 'RATE_LIMITED', 'AUDIT_UNAVAILABLE', 'QUERY_TIMEOUT']) expect(answerOfFailure(failureOf(code)), code).toEqual({ kind: 'unavailable' });
    expect(answerOfFailure(unreachable.failure)).toEqual({ kind: 'could-not-read' });
    expect(answerOfFailure(failureOf('INTERNAL_ERROR'))).toEqual({ kind: 'could-not-read' });
  });

  it('reads no display when the route refuses', async () => {
    const readRefs = readsAll();
    const client = fakeClient({ getAgentRunResult: async () => refused('NOT_FOUND'), readRefs });
    expect(await readLeads(STATE, client, REQUEST)).toEqual({ kind: 'not-found' });
    expect(readRefs).not.toHaveBeenCalled();
  });
});

describe('the display read', () => {
  it('reads in chunks of at most the route’s maximum, under the viewer’s mask, for the investigation’s source', async () => {
    const keys = Array.from({ length: MAX_READ_REFS + 5 }, (_, index) => entityKey(`e-${index}`));
    const readRefs = readsAll();
    const display = await readLeadsDisplay(fakeClient({ readRefs }), { ...REQUEST, mask: true }, keys);
    expect(readRefs.mock.calls.map(([request]) => [request.sourceId, request.mask, request.entities.length])).toEqual([
      [SOURCE, true, MAX_READ_REFS],
      [SOURCE, true, 5],
    ]);
    expect(display.size).toBe(MAX_READ_REFS + 5);
  });

  it('reads a failed chunk again alone, and leaves a reference still unread without an entry, never with an earlier title', async () => {
    const keys = Array.from({ length: MAX_READ_REFS + 1 }, (_, index) => entityKey(`e-${index}`));
    const all = readsAll();
    let failures = 0;
    const readRefs = vi.fn<ApiClient['readRefs']>(async (request) => {
      if (request.entities.length === 1) {
        failures += 1;
        return unreachable;
      }
      return all(request);
    });
    const display = await readLeadsDisplay(fakeClient({ readRefs }), REQUEST, keys);
    expect(failures).toBe(2);
    expect(readRefs).toHaveBeenCalledTimes(3);
    expect(display.has(entityKey(`e-${MAX_READ_REFS}`))).toBe(false);
    expect(display.size).toBe(MAX_READ_REFS);
  });

  it('gives no entry to a reference the read reports missing, or to a key of another source or one it cannot read', async () => {
    const otherSource = JSON.stringify(['node', 'source-2', 'type-a', 'e-9']);
    const display = await readLeadsDisplay(fakeClient({ readRefs: readsAll(new Set(['e-2'])) }), REQUEST, [entityKey('e-1'), entityKey('e-2'), otherSource, 'not a key']);
    expect([...display.keys()]).toEqual([entityKey('e-1')]);
  });

  it('reads the ends of a cited relationship so that it is titled by them as they are now', async () => {
    const readRefs = readsAll();
    const key = relationshipKey('r-1', 'e-1', 'e-2');
    const display = await readLeadsDisplay(fakeClient({ readRefs }), REQUEST, [key]);
    expect(readRefs).toHaveBeenCalledTimes(2);
    const entry = display.get(key);
    expect(entry?.kind === 'edge' ? [entry.from?.ref.stableId, entry.to?.ref.stableId] : undefined).toEqual(['e-1', 'e-2']);
  });
});

describe('the leads of a run', () => {
  it('asks the route for the investigation and run, then reads the display of every subject and reference, and keeps the mask it read under', async () => {
    const result = resultOf([leadOf(1, [entityKey('e-1'), entityKey('e-2')]), leadOf(2, [entityKey('e-2'), entityKey('e-3')])]);
    const getAgentRunResult = vi.fn<ApiClient['getAgentRunResult']>(async () => ok(result));
    const readRefs = readsAll();
    const answer = await readLeads(STATE, fakeClient({ getAgentRunResult, readRefs }), { ...REQUEST, mask: true });
    expect(getAgentRunResult).toHaveBeenCalledWith('inv-1', RUN_ID);
    expect(readRefs.mock.calls.flatMap(([request]) => request.entities.map((ref) => ref.stableId))).toEqual(['e-1', 'e-2', 'e-3']);
    expect(answer.kind === 'ready' ? [answer.mask, contentOf(answer.held)?.result, contentOf(answer.held)?.display.size] : undefined).toEqual([true, result, 3]);
  });

  it('passes on that more leads were found than shown, with no number', async () => {
    const answer = await readLeads(
      STATE,
      fakeClient({ getAgentRunResult: async () => ok(resultOf([leadOf(1, [entityKey('e-1')])], { leadsNotShown: { quality: 'unknown' } })), readRefs: readsAll() }),
      REQUEST,
    );
    expect(answer.kind === 'ready' ? contentOf(answer.held)?.result.leadsNotShown : undefined).toEqual({ quality: 'unknown' });
  });
});

describe('the reads of an add and of a card', () => {
  it('reads every cited element for an add, with the ends of a cited relationship', async () => {
    const read = await readCited(STATE, fakeClient({ readRefs: readsAll() }), REQUEST, [entityKey('a-1'), relationshipKey('r-1', 'e-1', 'e-2')]);
    expect(read?.nodes.map((each) => each.ref.stableId).sort()).toEqual(['a-1', 'e-1', 'e-2']);
    expect(read?.edges.map((each) => ('stableId' in each.ref ? each.ref.stableId : undefined))).toEqual(['r-1']);
  });

  it('reads nothing for an add when a chunk still fails after its second read, so nothing partial reaches the canvas', async () => {
    const all = readsAll();
    const keys = Array.from({ length: MAX_READ_REFS + 1 }, (_, index) => entityKey(`a-${index}`));
    const readRefs = vi.fn<ApiClient['readRefs']>(async (request, signal) => (request.entities.length === 1 ? unreachable : all(request, signal)));
    expect(await readCited(STATE, fakeClient({ readRefs }), REQUEST, keys)).toBeUndefined();
    expect(readRefs).toHaveBeenCalledTimes(3);
  });

  it('tells an element the source no longer returns from one that could not be read', async () => {
    expect(await readElement(STATE, fakeClient({ readRefs: readsAll(new Set(['gone'])) }), REQUEST, entityKey('gone'))).toEqual({ kind: 'gone' });
    expect(await readElement(STATE, fakeClient({ readRefs: async () => unreachable }), REQUEST, entityKey('a-1'))).toEqual({ kind: 'failed' });
    expect((await readElement(STATE, fakeClient({ readRefs: readsAll() }), REQUEST, entityKey('a-1'))).kind).toBe('ready');
  });
});
