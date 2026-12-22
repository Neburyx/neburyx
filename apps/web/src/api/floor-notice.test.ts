import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from './client.js';
import { noticingMaskFloor } from './floor-notice.js';

const answered = (headers: Readonly<Record<string, string>>, status = 200, body: unknown = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });
const floored = { 'x-neburyx-mask-floor': 'policy' };

async function heard(response: Response) {
  const onMaskFloor = vi.fn();
  const given = await noticingMaskFloor(() => Promise.resolve(response), onMaskFloor)('/v1/search/entities');
  const body = await given.text();
  await new Promise((done) => setTimeout(done, 10));
  return { times: onMaskFloor.mock.calls.length, body };
}

afterEach(() => vi.unstubAllGlobals());

describe('an answer made under the masking floor of the policy', () => {
  it.each([[200], [403]])('is noticed by its header (status %s), and its body is still there for the caller to read', async (status) => {
    expect(await heard(answered(floored, status, { kept: 1 }))).toEqual({ times: 1, body: '{"kept":1}' });
  });

  it('is told only after the one who asked has had the answer', async () => {
    const order: string[] = [];
    const given = await noticingMaskFloor(() => Promise.resolve(answered(floored)), () => order.push('floor'))('/v1/search/entities');
    await given.json().then(() => order.push('answer'));
    await vi.waitFor(() => expect(order).toEqual(['answer', 'floor']));
  });

  it.each([
    ['content that spells a policy mark, as a property value or a saved document may', answered({}, 200, { dataClass: 'text', masked: true, maskedBy: 'policy', key: 'holder' })],
    ['a header that says something else', answered({ 'x-neburyx-mask-floor': 'request' })],
  ])('says nothing for %s', async (_case, response) => {
    expect((await heard(response)).times).toBe(0);
  });

  it('is noticed by the client that was asked to say so, whichever call it answered', async () => {
    const onMaskFloor = vi.fn();
    vi.stubGlobal('fetch', () => Promise.resolve(answered(floored)));
    await createApiClient(undefined, { onMaskFloor }).getSources();
    await vi.waitFor(() => expect(onMaskFloor).toHaveBeenCalledOnce());
  });
});
