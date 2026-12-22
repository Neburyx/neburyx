import { describe, expect, it, vi } from 'vitest';
import { createApiClient } from './client.js';
import { noticingPolicyMarks } from './policy-marks.js';

const answered = (body: unknown, status = 200, type = 'application/json; charset=utf-8') => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } });
const property = (over: Readonly<Record<string, unknown>>) => ({ key: 'holder', dataClass: 'text', masked: false, ...over });
const marked = { nodes: [{ properties: [property({ value: '•••', masked: true, maskedBy: 'policy' })] }] };
const spelt = { key: 'holder', dataClass: 'text', masked: true, maskedBy: 'policy' };

async function heard(response: Response) {
  const onMarked = vi.fn();
  const given = await noticingPolicyMarks(() => Promise.resolve(response), onMarked)('/v1/search/entities');
  const body = await given.text();
  await new Promise((done) => setTimeout(done, 0));
  return { times: onMarked.mock.calls.length, body };
}

describe('an answer that holds a property the policy masked', () => {
  it('is noticed, and its body is still there for the caller to read', async () => {
    expect(await heard(answered(marked))).toEqual({ times: 1, body: JSON.stringify(marked) });
  });

  it.each([
    ['an answer masked because the request asked', answered({ properties: [{ maskedBy: 'request' }] })],
    ['a value that only spells the marker', answered({ properties: [property({ value: '"maskedBy":"policy"' })] })],
    ['a structured value of the source that holds the marker', answered({ properties: [property({ dataClass: 'other', value: { maskedBy: 'policy' } })] })],
    ['a list value of the source that holds a property like a masked one', answered({ properties: [property({ dataClass: 'list', value: [spelt] })] })],
    ['a body that is not JSON after all', answered('{"maskedBy":"policy"')],
    ['a refusal', answered(marked, 403)],
    ['a streamed answer', answered(marked, 200, 'application/x-ndjson')],
    ['a file', answered(marked, 200, 'application/zip')],
  ])('says nothing for %s', async (_case, response) => {
    expect((await heard(response)).times).toBe(0);
  });

  it('is noticed by the client that was asked to say so, whichever call it answered', async () => {
    const onPolicyMark = vi.fn();
    vi.stubGlobal('fetch', () => Promise.resolve(answered(marked)));
    await createApiClient(undefined, { onPolicyMark }).getSources();
    await vi.waitFor(() => expect(onPolicyMark).toHaveBeenCalledOnce());
    vi.unstubAllGlobals();
  });
});
