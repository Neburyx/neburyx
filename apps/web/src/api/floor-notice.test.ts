import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from './client.js';
import { noticingMaskFloor } from './floor-notice.js';
import { readTurnStream } from './turn-stream.js';

const answered = (headers: Readonly<Record<string, string>>, status = 200, body: unknown = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });
const floored = { 'x-neburyx-mask-floor': 'policy', 'x-neburyx-mask-source': 'demo' };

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

  const chunk = new TextEncoder().encode('{"step":1}\n');

  async function streamed(source: UnderlyingSource<Uint8Array>) {
    const onMaskFloor = vi.fn();
    const response = new Response(new ReadableStream(source), { headers: floored });
    const given = await noticingMaskFloor(() => Promise.resolve(response), onMaskFloor)('/v1/assistant/turns');
    const reader = given.body?.getReader();
    if (reader === undefined) throw new Error('the answer has a body');
    return { reader, onMaskFloor };
  }

  it.each([
    ['a line that cannot be read', new TextEncoder().encode('not a line of a turn\n')],
    ['bytes that are not UTF-8', new Uint8Array([0xff, 0xfe, 0x0a])],
  ])('tells of the floor, once, when a turn stops at %s, and the source is stopped', async (_case, bad) => {
    const onMaskFloor = vi.fn();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ pull: (controller) => controller.enqueue(bad), cancel });
    const given = await noticingMaskFloor(() => Promise.resolve(new Response(body, { headers: floored })), onMaskFloor)('/v1/assistant/turns');
    expect(await readTurnStream(given.body, () => undefined, undefined)).toEqual({ kind: 'broken' });
    await new Promise((done) => setTimeout(done, 10));
    expect(cancel).toHaveBeenCalledOnce();
    expect(onMaskFloor).toHaveBeenCalledOnce();
  });

  it('lets a stream that is given up early stop at the source, and tells of the floor then', async () => {
    const cancel = vi.fn();
    const { reader, onMaskFloor } = await streamed({ pull: (controller) => controller.enqueue(chunk), cancel });
    await reader.read();
    await reader.cancel();
    expect(cancel).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(onMaskFloor).toHaveBeenCalledOnce());
  });

  it('tells of the floor when the stream breaks off, and the reader still learns that it did', async () => {
    let pulls = 0;
    const { reader, onMaskFloor } = await streamed({ pull: (controller) => ((pulls += 1) === 1 ? controller.enqueue(chunk) : controller.error(new Error('broken off'))) });
    await reader.read();
    await expect(reader.read()).rejects.toThrow('broken off');
    await vi.waitFor(() => expect(onMaskFloor).toHaveBeenCalledOnce());
  });

  it('is noticed on an answer that has no body', async () => {
    const onMaskFloor = vi.fn();
    await noticingMaskFloor(() => Promise.resolve(new Response(null, { status: 204, headers: floored })), onMaskFloor)('/v1/x');
    await vi.waitFor(() => expect(onMaskFloor).toHaveBeenCalledOnce());
  });

  it.each([
    ['content that spells a policy mark, as a property value or a saved document may', answered({}, 200, { dataClass: 'text', masked: true, maskedBy: 'policy', key: 'holder' })],
    ['a header that says something else', answered({ 'x-neburyx-mask-floor': 'request', 'x-neburyx-mask-source': 'demo' })],
    ['an answer under the floor that names no source', answered({ 'x-neburyx-mask-floor': 'policy' })],
  ])('says nothing for %s', async (_case, response) => {
    expect((await heard(response)).times).toBe(0);
  });

  it('is noticed by the client that was asked to say so, whichever call it answered', async () => {
    const onMaskFloor = vi.fn();
    vi.stubGlobal('fetch', () => Promise.resolve(answered(floored)));
    await createApiClient(undefined, { onMaskFloor }).getSources();
    await vi.waitFor(() => expect(onMaskFloor).toHaveBeenCalledExactlyOnceWith('demo'));
  });
});
