import type { GraphNode, ReadRefsResponse } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ApiClient } from '../api/client.js';
import { node as plainNode } from '../state/test-data.js';
import { readMaskedView } from './masked-read.js';

const A = { sourceId: 'demo', entityType: 'type-a', stableId: 'A' };
const REFS = { entities: [A], edges: [], aggregates: [], derived: [] };
const maskedNode = (id: string, canExport = true): GraphNode => ({ ...plainNode('demo', id), authorization: { canInspect: true, canExport }, properties: [{ key: 'field-a', value: '••••', dataClass: 'text', masked: true, maskedBy: 'request' }] });
const clientOf = (answer: ReadRefsResponse, requests: unknown[] = []): ApiClient =>
  ({ readRefs: (request: unknown) => (requests.push(request), Promise.resolve({ ok: true, value: answer })) }) as unknown as ApiClient;
const answerOf = (nodes: GraphNode[], missing: ReadRefsResponse['missing'] = { entities: [], edges: [] }): ReadRefsResponse => ({ nodes, edges: [], missing }) as ReadRefsResponse;

describe('the masked read of a view for a picture of a pack, which has no export header', () => {
  it('reads with the mask on and gives the items without comparing a masked-field count', async () => {
    const requests: unknown[] = [];
    const result = await readMaskedView(clientOf(answerOf([maskedNode('A')]), requests), 'demo', REFS, undefined);
    expect(result.ok).toBe(true);
    expect(requests).toEqual([expect.objectContaining({ mask: true, sourceId: 'demo' })]);
  });

  it.each([
    ['an item reported missing', answerOf([maskedNode('A')], { entities: [A as never], edges: [] })],
    ['an item that did not come back', answerOf([])],
    ['an item the person may not export', answerOf([maskedNode('A', false)])],
  ])('refuses the read as a whole for %s', async (_name, answer) => {
    expect(await readMaskedView(clientOf(answer), 'demo', REFS, undefined)).toEqual({ ok: false });
  });

  it('refuses a read that failed', async () => {
    const failing = { readRefs: () => Promise.resolve({ ok: false, failure: { code: 'INTERNAL_ERROR' } }) } as unknown as ApiClient;
    expect(await readMaskedView(failing, 'demo', REFS, undefined)).toEqual({ ok: false });
  });
});
