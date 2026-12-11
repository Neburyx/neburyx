import { crc32 } from 'node:zlib';
import { checkPng, type GraphNode } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { PictureCapture } from '../canvas/masked-picture.js';
import { node as plainNode } from '../state/test-data.js';
import type { MaskedRead } from './masked-read.js';
import { pictureForPack } from './pack-picture.js';
import { drawingBoundsFor } from './picture.js';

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
const png = (...extra: Uint8Array[]): Blob => new Blob([Buffer.from(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), chunk('IHDR', header), ...extra, chunk('IDAT', Uint8Array.of(1, 2, 3)), chunk('IEND')].map((part) => Buffer.from(part)), { type: 'image/png' });

const UNMASKED = 'ACCT-4417-0093';
const MASKED = 'ACCT-••••-••••';
const maskedNode = (id: string): GraphNode => ({ ...plainNode('demo', id), display: { title: MASKED, type: 'type-a' }, properties: [{ key: 'field-a', value: MASKED, dataClass: 'text', masked: true, maskedBy: 'request' }] });
const read = (nodes: readonly GraphNode[]): MaskedRead => ({ ok: true, nodes, edges: [] });
const boom = (): never => {
  throw new Error('the canvas has nothing to draw');
};

describe('the picture of the view for a pack', () => {
  it('gives no picture, and never the canvas, when the masked read fails', async () => {
    const snapshot = vi.fn(() => Promise.resolve(png()));
    const draw = vi.fn(() => Promise.resolve(png()));
    const apart = { graph: {}, draw } as unknown as PictureCapture;
    expect(await pictureForPack({ mask: true, canvasShowsMasked: false, snapshot, apart, readMasked: () => Promise.resolve({ ok: false }) })).toBeUndefined();
    expect(snapshot).not.toHaveBeenCalled();
    expect(draw).not.toHaveBeenCalled();
  });

  it.each([
    ['the masked drawing throws', { draw: () => Promise.reject(new Error('an item has no counterpart')) }],
    ['the masked read throws', { readMasked: () => Promise.reject(new Error('offline')) }],
    ['the masked drawing is not a PNG', { draw: () => Promise.resolve(new Blob(['not a picture'])) }],
    ['the masked drawing is a PNG over the byte limit', { draw: () => Promise.resolve(png(chunk('PLTE', new Uint8Array(3)), chunk('sRGB', new Uint8Array(1)), new Uint8Array(8_400_000))) }],
  ] as [string, { draw?: () => Promise<Blob>; readMasked?: () => Promise<MaskedRead> }][])('gives no picture, and never the canvas, when %s', async (_name, over) => {
    const snapshot = vi.fn(() => Promise.resolve(png()));
    const apart = { graph: {}, draw: over.draw ?? (() => Promise.resolve(png())) } as unknown as PictureCapture;
    expect(await pictureForPack({ mask: true, canvasShowsMasked: false, snapshot, apart, readMasked: over.readMasked ?? (() => Promise.resolve(read([maskedNode('A')]))) })).toBeUndefined();
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('gives no picture and never takes the canvas when the capture is masked, the canvas shows unmasked values and no masked drawing is given', async () => {
    const snapshot = vi.fn(() => Promise.resolve(png()));
    expect(await pictureForPack({ mask: true, canvasShowsMasked: false, snapshot, readMasked: () => Promise.resolve(read([maskedNode('A')])) })).toBeUndefined();
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('takes the canvas for a masked capture whose canvas already shows masked values, and does not read', async () => {
    const snapshot = vi.fn(() => Promise.resolve(png()));
    const readMasked = vi.fn(() => Promise.resolve({ ok: false } as const));
    expect(await pictureForPack({ mask: true, canvasShowsMasked: true, snapshot, readMasked })).toBeDefined();
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(readMasked).not.toHaveBeenCalled();
  });

  it('gives no picture, and does not read the blob, when the drawing is larger than the picture may be', async () => {
    const big = { size: 8_388_609, arrayBuffer: vi.fn(() => Promise.resolve(new ArrayBuffer(0))) } as unknown as Blob;
    expect(await pictureForPack({ mask: false, canvasShowsMasked: false, snapshot: () => Promise.resolve(big), readMasked: () => Promise.resolve({ ok: false }) })).toBeUndefined();
    expect(big.arrayBuffer).not.toHaveBeenCalled();
  });

  it('gives no picture when the canvas has nothing to draw or cannot be drawn', async () => {
    expect(await pictureForPack({ mask: false, canvasShowsMasked: false, snapshot: () => boom(), readMasked: () => Promise.resolve({ ok: false }) })).toBeUndefined();
    expect(await pictureForPack({ mask: false, canvasShowsMasked: false, snapshot: () => Promise.resolve(new Blob([])), readMasked: () => Promise.resolve({ ok: false }) })).toBeUndefined();
  });

  it('draws a masked capture only from the masked read, with the masked labels and not the unmasked values, and never takes the canvas snapshot', async () => {
    const snapshot = vi.fn(() => Promise.resolve(png()));
    const draw = vi.fn((_items: unknown, _bounds: unknown) => Promise.resolve(png()));
    const readMasked = vi.fn(() => Promise.resolve(read([maskedNode('A'), maskedNode('B')])));
    const result = await pictureForPack({ mask: true, canvasShowsMasked: false, snapshot, apart: { graph: {}, draw } as unknown as PictureCapture, readMasked });
    expect(result).toBeDefined();
    expect(readMasked).toHaveBeenCalledTimes(1);
    expect(snapshot).not.toHaveBeenCalled();
    expect(draw).toHaveBeenCalledTimes(1);
    const [items, bounds] = draw.mock.calls[0] ?? [];
    expect(bounds).toEqual(drawingBoundsFor());
    expect(JSON.stringify(items)).toContain(MASKED);
    expect(JSON.stringify(items)).not.toContain(UNMASKED);
  });

  it('takes the canvas snapshot within the picture bounds for a capture that shows its own values, and gives its bytes', async () => {
    const snapshot = vi.fn((_bounds: unknown) => Promise.resolve(png()));
    const readMasked = vi.fn(() => Promise.resolve({ ok: false } as const));
    const result = await pictureForPack({ mask: false, canvasShowsMasked: false, snapshot, readMasked });
    expect(snapshot).toHaveBeenCalledWith(drawingBoundsFor());
    expect(readMasked).not.toHaveBeenCalled();
    expect(checkPng(result ?? new Uint8Array())).toEqual({ ok: true, width: 4, height: 4 });
  });

  it('leaves out a chunk the browser added that the server does not accept, so the server\'s check passes', async () => {
    const withExtras = png(chunk('iCCP', Uint8Array.of(0x70, 0, 0, 9)), chunk('iDOT', new Uint8Array(28)), chunk('tEXt', new TextEncoder().encode('a\0b')), chunk('sRGB', new Uint8Array(1)));
    const result = await pictureForPack({ mask: false, canvasShowsMasked: false, snapshot: () => Promise.resolve(withExtras), readMasked: () => Promise.resolve({ ok: false }) });
    expect(checkPng(result ?? new Uint8Array()).ok).toBe(true);
    expect(Buffer.from(result ?? []).includes(Buffer.from('tEXt'))).toBe(false);
    expect(Buffer.from(result ?? []).includes(Buffer.from('iDOT'))).toBe(false);
    expect(Buffer.from(result ?? []).includes(Buffer.from('sRGB'))).toBe(true);
  });
});
