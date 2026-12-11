import { MAX_VIEW_IMAGE_AREA, MAX_VIEW_IMAGE_BYTES, MAX_VIEW_IMAGE_EDGE } from './evidence-capture.js';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** The size of a chunk's length, type and CRC around its data. */
const FRAME = 12;
const HEADER_LENGTH = 13;
const MAX_CHUNK_LENGTH = 0x7fffffff;
const MAX_PALETTE_BYTES = 768;
/** The chunks a pack picture may hold: the header, the palette, the image data, the end, and the colour and size notes of a browser canvas. Nothing that can carry text. */
const ACCEPTED = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'sRGB', 'gAMA', 'cHRM', 'pHYs']);
/** The chunks before the image data, with the length each one must have where it is fixed. */
const FIXED_LENGTH: Readonly<Record<string, number | undefined>> = { sRGB: 1, gAMA: 4, cHRM: 32, pHYs: 9 };
const BEFORE_PALETTE = new Set(['sRGB', 'gAMA', 'cHRM']);
const BEFORE_DATA = new Set(['PLTE', 'pHYs', ...BEFORE_PALETTE]);
/** 8-bit RGB and RGBA, the two a browser canvas encodes. */
const COLOUR_TYPES = new Set([2, 6]);

const CRC_TABLE: readonly number[] = Array.from({ length: 256 }, (_unused, n) => {
  let value = n;
  for (let bit = 0; bit < 8; bit += 1) value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes: Uint8Array, from: number, to: number): number {
  let value = 0xffffffff;
  for (let at = from; at < to; at += 1) value = (CRC_TABLE[(value ^ (bytes[at] ?? 0)) & 0xff] ?? 0) ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

export type PngRefusal =
  | 'empty'
  | 'too-large'
  | 'bad-signature'
  | 'truncated-chunk'
  | 'bad-crc'
  | 'first-chunk-not-header'
  | 'bad-header'
  | 'unsupported-format'
  | 'bad-dimensions'
  | 'chunk-not-allowed'
  | 'repeated-chunk'
  | 'bad-chunk'
  | 'chunk-out-of-order'
  | 'no-image-data'
  | 'missing-end'
  | 'trailing-bytes';

export type PngCheck = { readonly ok: true; readonly width: number; readonly height: number } | { readonly ok: false; readonly reason: PngRefusal };

const refuse = (reason: PngRefusal): PngCheck => ({ ok: false, reason });
const isLetter = (code: number | undefined): boolean => code !== undefined && ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a));
const typeOf = (bytes: Uint8Array, at: number): string => String.fromCharCode(bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0, bytes[at + 3] ?? 0);
const hasSignature = (bytes: Uint8Array): boolean => bytes.length >= SIGNATURE.length && SIGNATURE.every((value, index) => bytes[index] === value);

/**
 * Whether bytes are a plain PNG of the kind a browser canvas makes, judged from its chunks alone: the image data is never inflated or decoded. A PNG is refused for a chunk that can carry text or
 * anything the view did not show, for a size over the bounds, and for any irregularity in its frame. This is a check of structure and bounds, not of what the picture shows.
 */
export function checkPng(bytes: Uint8Array): PngCheck {
  if (bytes.length === 0) return refuse('empty');
  if (bytes.length > MAX_VIEW_IMAGE_BYTES) return refuse('too-large');
  if (!hasSignature(bytes)) return refuse('bad-signature');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seen = new Set<string>();
  let at = SIGNATURE.length;
  let width = 0;
  let height = 0;
  let dataBytes = 0;
  let afterData = false;
  let afterPalette = false;
  let ended = false;
  while (at < bytes.length) {
    if (ended) return refuse('trailing-bytes');
    if (at + FRAME > bytes.length) return refuse('truncated-chunk');
    const length = view.getUint32(at);
    if (length > MAX_CHUNK_LENGTH || length > bytes.length - at - FRAME) return refuse('truncated-chunk');
    if (![4, 5, 6, 7].every((offset) => isLetter(bytes[at + offset]))) return refuse('chunk-not-allowed');
    const type = typeOf(bytes, at + 4);
    if (crc32(bytes, at + 4, at + 8 + length) !== view.getUint32(at + 8 + length)) return refuse('bad-crc');
    if (at === SIGNATURE.length && type !== 'IHDR') return refuse('first-chunk-not-header');
    if (!ACCEPTED.has(type)) return refuse('chunk-not-allowed');
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      if (seen.has('IHDR')) return refuse('repeated-chunk');
      if (length !== HEADER_LENGTH) return refuse('bad-header');
      const dataView = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = dataView.getUint32(0);
      height = dataView.getUint32(4);
      if (data[10] !== 0 || data[11] !== 0) return refuse('bad-header');
      if (data[8] !== 8 || !COLOUR_TYPES.has(data[9] ?? -1) || data[12] !== 0) return refuse('unsupported-format');
      if (width < 1 || height < 1 || width > MAX_VIEW_IMAGE_EDGE || height > MAX_VIEW_IMAGE_EDGE || width * height > MAX_VIEW_IMAGE_AREA) return refuse('bad-dimensions');
    } else if (type === 'IDAT') {
      if (afterData) return refuse('chunk-out-of-order');
      dataBytes += length;
    } else if (type === 'IEND') {
      if (length !== 0) return refuse('bad-chunk');
      if (!seen.has('IDAT')) return refuse('no-image-data');
      ended = true;
    } else if (BEFORE_DATA.has(type)) {
      if (seen.has(type)) return refuse('repeated-chunk');
      if (seen.has('IDAT') || (afterPalette && BEFORE_PALETTE.has(type))) return refuse('chunk-out-of-order');
      const fixed = FIXED_LENGTH[type];
      if (fixed !== undefined && length !== fixed) return refuse('bad-chunk');
      if (type === 'PLTE' && (length === 0 || length % 3 !== 0 || length > MAX_PALETTE_BYTES)) return refuse('bad-chunk');
      if (type === 'sRGB' && (data[0] ?? 4) > 3) return refuse('bad-chunk');
      if (type === 'pHYs' && (data[8] ?? 2) > 1) return refuse('bad-chunk');
      if (type === 'PLTE') afterPalette = true;
    }
    if (type !== 'IDAT' && seen.has('IDAT')) afterData = true;
    seen.add(type);
    at += FRAME + length;
  }
  if (!ended) return refuse(seen.has('IDAT') ? 'missing-end' : 'no-image-data');
  if (dataBytes === 0) return refuse('no-image-data');
  return { ok: true, width, height };
}

/**
 * The PNG with every chunk outside the accepted set left out, each kept chunk as it was (its own CRC stays right), or undefined when the bytes are not framed as a PNG. A browser may add a chunk of its
 * own to what a canvas encodes; this is how the browser gives the server only what it accepts. The result still has to pass `checkPng`.
 */
export function keepAcceptedPngChunks(bytes: Uint8Array): Uint8Array | undefined {
  if (!hasSignature(bytes)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [bytes.subarray(0, SIGNATURE.length)];
  let at = SIGNATURE.length;
  while (at < bytes.length) {
    if (at + FRAME > bytes.length) return undefined;
    const length = view.getUint32(at);
    if (length > MAX_CHUNK_LENGTH || length > bytes.length - at - FRAME) return undefined;
    if (ACCEPTED.has(typeOf(bytes, at + 4))) parts.push(bytes.subarray(at, at + FRAME + length));
    at += FRAME + length;
  }
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let written = 0;
  for (const part of parts) {
    out.set(part, written);
    written += part.length;
  }
  return out;
}
