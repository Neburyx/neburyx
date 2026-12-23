import { crc32 } from 'node:zlib';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { EvidencePackCaptureRequest, EvidencePackCreated, GraphEdge, GraphNode } from '@neburyx/contracts';
import type { ApiFailure, ApiResult } from '../api/client.js';
import type { PictureCapture } from '../canvas/masked-picture.js';
import { node as plainNode } from '../state/test-data.js';
import { renderExport, shownState, type Capture, type Snapshot } from './harness.js';

function chunk(type: string, data: Uint8Array = new Uint8Array()): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)) >>> 0);
  return out;
}
const header = new Uint8Array(13);
new DataView(header.buffer).setUint32(0, 4);
new DataView(header.buffer).setUint32(4, 4);
header.set([8, 6, 0, 0, 0], 8);
const png = (mark: number): Blob => new Blob([Buffer.from(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), Buffer.from(chunk('IHDR', header)), Buffer.from(chunk('IDAT', Uint8Array.of(1, 2, mark))), Buffer.from(chunk('IEND'))]);
const base64 = async (blob: Blob): Promise<string> => Buffer.from(await blob.arrayBuffer()).toString('base64');

const CANVAS = png(1);
const REDRAWN = png(2);
const CREATED: EvidencePackCreated = { packId: 'pack-1', sha256: 'a'.repeat(64), sizeBytes: 1200, createdAtUtc: '2026-12-11T10:15:00.000Z' };
const ok = <T,>(value: T): Promise<ApiResult<T>> => Promise.resolve({ ok: true, value });
const fail = (failure: ApiFailure): Promise<ApiResult<never>> => Promise.resolve({ ok: false, failure });
const dialog = () => screen.getByRole('dialog', { name: 'Export current view' });
const AVAILABLE = () => ok({ available: true as const });
const maskedNode = (id: string): GraphNode => ({ ...plainNode('demo', id), display: { title: 'J••• L•••', type: 'type-a' }, properties: [{ key: 'holder', value: 'J••• L•••', dataClass: 'name', masked: true, maskedBy: 'request' }] });
const readOf = (nodes: readonly GraphNode[], edges: readonly GraphEdge[] = []) => ok({ nodes: [...nodes], edges: [...edges], missing: { entities: [] as never[], edges: [] as never[] } });

async function opened(options: { overrides?: object; snapshot?: Snapshot; draw?: PictureCapture['draw']; mask?: boolean } = {}) {
  const state = shownState('open');
  const draw = vi.fn<PictureCapture['draw']>(options.draw ?? (() => Promise.resolve(REDRAWN)));
  const capture = vi.fn<Capture>(() => ({ graph: state.loadedGraph(), draw }));
  const snapshot = vi.fn<Snapshot>(options.snapshot ?? (() => Promise.resolve(CANVAS)));
  const rendered = renderExport(state, { evidencePackStatus: AVAILABLE, ...options.overrides }, snapshot, undefined, undefined, capture);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Export' }));
  await user.click(within(dialog()).getByRole('radio', { name: 'Evidence pack' }));
  if (options.mask === true) await user.click(within(dialog()).getByRole('button', { name: 'Mask critical fields' }));
  return { ...rendered, user, draw, capture, snapshot, state };
}

const make = (user: ReturnType<typeof userEvent.setup>) => user.click(within(dialog()).getByRole('button', { name: /^(Create evidence pack|Try again)$/ }));

describe('the picture of the view in the pack the dialog makes', () => {
  it('sends the picture of the canvas as it is, as base64 text, when the canvas shows what the pack is to show', async () => {
    const requests: EvidencePackCaptureRequest[] = [];
    const createEvidencePack = vi.fn((_id: string, body: EvidencePackCaptureRequest) => (requests.push(body), ok(CREATED)));
    const { user, snapshot, draw } = await opened({ overrides: { createEvidencePack } });
    await make(user);
    await waitFor(() => expect(createEvidencePack).toHaveBeenCalled());
    expect(requests[0]?.viewImage).toBe(await base64(CANVAS));
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(draw).not.toHaveBeenCalled();
  });

  it('draws a masked pack from the items read again with the mask, and never takes the canvas', async () => {
    const requests: EvidencePackCaptureRequest[] = [];
    const createEvidencePack = vi.fn((_id: string, body: EvidencePackCaptureRequest) => (requests.push(body), ok(CREATED)));
    const readRefs = vi.fn(() => readOf([maskedNode('A')]));
    const { user, snapshot, draw } = await opened({ mask: true, overrides: { createEvidencePack, readRefs } });
    await make(user);
    await waitFor(() => expect(createEvidencePack).toHaveBeenCalled());
    expect(readRefs).toHaveBeenCalledWith(expect.objectContaining({ mask: true }), undefined);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(snapshot).not.toHaveBeenCalled();
    expect(requests[0]).toMatchObject({ mask: true, viewImage: await base64(REDRAWN) });
  });

  it('sends no picture, and makes the pack, when the masked read fails; the canvas is never drawn in its place', async () => {
    const requests: EvidencePackCaptureRequest[] = [];
    const createEvidencePack = vi.fn((_id: string, body: EvidencePackCaptureRequest) => (requests.push(body), ok(CREATED)));
    const { user, snapshot } = await opened({ mask: true, overrides: { createEvidencePack, readRefs: () => fail({ code: 'NETWORK_ERROR' } as unknown as ApiFailure) } });
    await make(user);
    await waitFor(() => expect(within(dialog()).getByText('Evidence pack created.')).toBeTruthy());
    expect(requests[0]).not.toHaveProperty('viewImage');
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('sends no picture, and makes the pack, when nothing can be drawn, and says nothing of it', async () => {
    const requests: EvidencePackCaptureRequest[] = [];
    const { user } = await opened({ snapshot: () => Promise.reject(new Error('nothing is drawn')), overrides: { createEvidencePack: (_id: string, body: EvidencePackCaptureRequest) => (requests.push(body), ok(CREATED)) } });
    await make(user);
    await waitFor(() => expect(within(dialog()).getByText('Evidence pack created.')).toBeTruthy());
    expect(requests[0]).not.toHaveProperty('viewImage');
    expect(within(dialog()).queryByText(/draw/i)).toBeNull();
  });

  it('shows the sentence of the server when it refuses the picture, and the next try draws it again under a new key', async () => {
    const refused = { code: 'INVALID_REQUEST', message: 'The picture of this view was not accepted, so no pack was made.', retryable: false, traceId: 't', details: { reason: 'view-image-refused' } } as unknown as ApiFailure;
    const keys: string[] = [];
    let calls = 0;
    const createEvidencePack = vi.fn((_id: string, _body: EvidencePackCaptureRequest, key: string) => (keys.push(key), (calls += 1) === 1 ? fail(refused) : ok(CREATED)));
    const { user, snapshot } = await opened({ overrides: { createEvidencePack } });
    await make(user);
    await waitFor(() => expect(within(dialog()).getByText('The picture of this view was not accepted, so no pack was made.')).toBeTruthy());
    await make(user);
    await waitFor(() => expect(within(dialog()).getByText('Evidence pack created.')).toBeTruthy());
    expect(keys[1]).not.toBe(keys[0]);
    expect(snapshot).toHaveBeenCalledTimes(2);
  });

  it('keeps the same picture for a retry under the same key', async () => {
    const bodies: EvidencePackCaptureRequest[] = [];
    let calls = 0;
    const createEvidencePack = vi.fn((_id: string, body: EvidencePackCaptureRequest) => (bodies.push(body), (calls += 1) === 1 ? fail({ code: 'INTERNAL_ERROR', message: 'x', retryable: false, traceId: 't' } as ApiFailure) : ok(CREATED)));
    const { user, snapshot } = await opened({ overrides: { createEvidencePack } });
    await make(user);
    await waitFor(() => expect(within(dialog()).getByRole('button', { name: 'Try again' })).toBeTruthy());
    await make(user);
    await waitFor(() => expect(createEvidencePack).toHaveBeenCalledTimes(2));
    expect(bodies[1]).toEqual(bodies[0]);
    expect(snapshot).toHaveBeenCalledTimes(1);
  });

  it('is in the creating state while the picture is built', async () => {
    let release: (value: Blob) => void = () => undefined;
    const { user } = await opened({ snapshot: () => new Promise<Blob>((resolve) => (release = resolve)), overrides: { createEvidencePack: () => ok(CREATED) } });
    await make(user);
    expect(within(dialog()).getByText('Creating the evidence pack…')).toBeTruthy();
    expect((within(dialog()).getByRole('button', { name: 'Creating…' }) as HTMLButtonElement).disabled).toBe(true);
    release(CANVAS);
    await waitFor(() => expect(within(dialog()).getByText('Evidence pack created.')).toBeTruthy());
  });
});

describe('the picture of a pack when the masking policy is learned late', () => {
  it('sends no picture when the floor arrives while the canvas is drawn', async () => {
    const requests: EvidencePackCaptureRequest[] = [];
    let arrive: () => void = () => undefined;
    const { user, state } = await opened({
      snapshot: () => (arrive(), Promise.resolve(CANVAS)),
      overrides: { createEvidencePack: (_id: string, body: EvidencePackCaptureRequest) => (requests.push(body), ok(CREATED)) },
    });
    arrive = () => (state.setMask(true), state.lockMask('demo'));
    await make(user);
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).not.toHaveProperty('viewImage');
  });

  it('draws the picture again, under a new key, for a retry made after the floor arrived', async () => {
    const keys: string[] = [];
    const createEvidencePack = vi.fn((_id: string, _body: EvidencePackCaptureRequest, key: string) => (keys.push(key), keys.length === 1 ? fail({ code: 'NETWORK_UNAVAILABLE' } as ApiFailure) : ok(CREATED)));
    const { user, state, snapshot } = await opened({ overrides: { createEvidencePack } });
    await make(user);
    await waitFor(() => expect(within(dialog()).getByRole('button', { name: 'Try again' })).toBeTruthy());
    act(() => {
      state.setMask(true);
      state.lockMask('demo');
    });
    await make(user);
    await waitFor(() => expect(createEvidencePack).toHaveBeenCalledTimes(2));
    expect(snapshot).toHaveBeenCalledTimes(2);
    expect(keys[1]).not.toBe(keys[0]);
  });
});
