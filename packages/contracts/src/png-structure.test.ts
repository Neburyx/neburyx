import { crc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { MAX_VIEW_IMAGE_BYTES } from './evidence-capture.js';
import { checkPng, keepAcceptedPngChunks, type PngRefusal } from './png-structure.js';

const SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

function chunk(type: string, data: Uint8Array = new Uint8Array(), crcOffset = 0): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, (crc32(out.subarray(4, 8 + data.length)) + crcOffset) >>> 0);
  return out;
}

function header(over: { width?: number; height?: number; depth?: number; colour?: number; compression?: number; filter?: number; interlace?: number } = {}): Uint8Array {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, over.width ?? 4);
  view.setUint32(4, over.height ?? 4);
  data.set([over.depth ?? 8, over.colour ?? 6, over.compression ?? 0, over.filter ?? 0, over.interlace ?? 0], 8);
  return data;
}

const join = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) (out.set(part, at), (at += part.length));
  return out;
};

const IDAT = chunk('IDAT', Uint8Array.of(1, 2, 3));
const png = (...chunks: Uint8Array[]): Uint8Array => join(SIGNATURE, ...chunks);
const plain = (): Uint8Array => png(chunk('IHDR', header()), IDAT, chunk('IEND'));
const ZEROS = (length: number): Uint8Array => new Uint8Array(length);
const PROFILE = join(new TextEncoder().encode('profile'), Uint8Array.of(0, 0, 9, 9));

describe('the structure check of a PNG', () => {
  it.each<[string, Uint8Array, PngRefusal]>([
    ['no bytes', new Uint8Array(), 'empty'],
    ['bytes over the limit', new Uint8Array(MAX_VIEW_IMAGE_BYTES + 1), 'too-large'],
    ['another signature', join(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0), plain().subarray(8)), 'bad-signature'],
    ['a signature and nothing else', SIGNATURE, 'no-image-data'],
    ['a text chunk', png(chunk('IHDR', header()), chunk('tEXt', new TextEncoder().encode('k\0v')), IDAT, chunk('IEND')), 'chunk-not-allowed'],
    ['a compressed text chunk', png(chunk('IHDR', header()), chunk('zTXt', ZEROS(5)), IDAT, chunk('IEND')), 'chunk-not-allowed'],
    ['an international text chunk', png(chunk('IHDR', header()), chunk('iTXt', ZEROS(5)), IDAT, chunk('IEND')), 'chunk-not-allowed'],
    ['an exif chunk', png(chunk('IHDR', header()), chunk('eXIf', ZEROS(8)), IDAT, chunk('IEND')), 'chunk-not-allowed'],
    ['a time chunk', png(chunk('IHDR', header()), chunk('tIME', ZEROS(7)), IDAT, chunk('IEND')), 'chunk-not-allowed'],
    ['a transparency chunk', png(chunk('IHDR', header()), chunk('tRNS', ZEROS(6)), IDAT, chunk('IEND')), 'chunk-not-allowed'],
    ['a private chunk', png(chunk('IHDR', header()), chunk('prVt', ZEROS(2)), IDAT, chunk('IEND')), 'chunk-not-allowed'],
    ['an animation chunk', png(chunk('IHDR', header()), chunk('acTL', ZEROS(8)), IDAT, chunk('IEND')), 'chunk-not-allowed'],
    ['an interlaced header', png(chunk('IHDR', header({ interlace: 1 })), IDAT, chunk('IEND')), 'unsupported-format'],
    ['a palette colour type', png(chunk('IHDR', header({ colour: 3 })), IDAT, chunk('IEND')), 'unsupported-format'],
    ['a grey colour type', png(chunk('IHDR', header({ colour: 0 })), IDAT, chunk('IEND')), 'unsupported-format'],
    ['sixteen bits', png(chunk('IHDR', header({ depth: 16 })), IDAT, chunk('IEND')), 'unsupported-format'],
    ['another compression method', png(chunk('IHDR', header({ compression: 1 })), IDAT, chunk('IEND')), 'bad-header'],
    ['another filter method', png(chunk('IHDR', header({ filter: 1 })), IDAT, chunk('IEND')), 'bad-header'],
    ['a header of the wrong length', png(chunk('IHDR', ZEROS(12)), IDAT, chunk('IEND')), 'bad-header'],
    ['a width of zero', png(chunk('IHDR', header({ width: 0 })), IDAT, chunk('IEND')), 'bad-dimensions'],
    ['a height over the edge', png(chunk('IHDR', header({ height: 8193 })), IDAT, chunk('IEND')), 'bad-dimensions'],
    ['an area over the bound with each side within it', png(chunk('IHDR', header({ width: 8192, height: 2049 })), IDAT, chunk('IEND')), 'bad-dimensions'],
    ['a first chunk that is not the header', png(IDAT, chunk('IHDR', header()), chunk('IEND')), 'first-chunk-not-header'],
    ['a second header', png(chunk('IHDR', header()), chunk('IHDR', header()), IDAT, chunk('IEND')), 'repeated-chunk'],
    ['a wrong CRC', png(chunk('IHDR', header(), 1), IDAT, chunk('IEND')), 'bad-crc'],
    ['a wrong CRC in the image data', png(chunk('IHDR', header()), chunk('IDAT', Uint8Array.of(1, 2, 3), 1), chunk('IEND')), 'bad-crc'],
    ['a chunk that runs past the end', join(plain().subarray(0, plain().length - 5)), 'truncated-chunk'],
    ['a chunk length that claims more than there is', png(chunk('IHDR', header()), join(Uint8Array.of(0xff, 0xff, 0xff, 0xff), new TextEncoder().encode('IDAT'))), 'truncated-chunk'],
    ['image data split by another chunk', png(chunk('IHDR', header()), IDAT, chunk('pHYs', ZEROS(9)), IDAT, chunk('IEND')), 'chunk-out-of-order'],
    ['a colour chunk after the image data', png(chunk('IHDR', header()), IDAT, chunk('gAMA', ZEROS(4)), chunk('IEND')), 'chunk-out-of-order'],
    ['image data after the end', png(chunk('IHDR', header()), IDAT, chunk('IEND'), IDAT), 'trailing-bytes'],
    ['bytes after the end', join(plain(), Uint8Array.of(0)), 'trailing-bytes'],
    ['no image data', png(chunk('IHDR', header()), chunk('IEND')), 'no-image-data'],
    ['empty image data', png(chunk('IHDR', header()), chunk('IDAT'), chunk('IEND')), 'no-image-data'],
    ['no end', png(chunk('IHDR', header()), IDAT), 'missing-end'],
    ['an end chunk with data', png(chunk('IHDR', header()), IDAT, chunk('IEND', ZEROS(1))), 'bad-chunk'],
    ['a repeated gamma chunk', png(chunk('IHDR', header()), chunk('gAMA', ZEROS(4)), chunk('gAMA', ZEROS(4)), IDAT, chunk('IEND')), 'repeated-chunk'],
    ['an sRGB chunk of the wrong length', png(chunk('IHDR', header()), chunk('sRGB', ZEROS(2)), IDAT, chunk('IEND')), 'bad-chunk'],
    ['a chromaticity chunk of the wrong length', png(chunk('IHDR', header()), chunk('cHRM', ZEROS(31)), IDAT, chunk('IEND')), 'bad-chunk'],
    ['a physical size chunk of the wrong length', png(chunk('IHDR', header()), chunk('pHYs', ZEROS(8)), IDAT, chunk('IEND')), 'bad-chunk'],
    ['a palette that is not whole entries', png(chunk('IHDR', header()), chunk('PLTE', ZEROS(4)), IDAT, chunk('IEND')), 'bad-chunk'],
    ['a palette of more than 256 entries', png(chunk('IHDR', header()), chunk('PLTE', ZEROS(771)), IDAT, chunk('IEND')), 'bad-chunk'],
    ['a colour profile', png(chunk('IHDR', header()), chunk('iCCP', PROFILE), IDAT, chunk('IEND')), 'chunk-not-allowed'],
    ['a chunk type that is not four letters', png(chunk('IHDR', header()), chunk('ab1d', ZEROS(1)), IDAT, chunk('IEND')), 'chunk-not-allowed'],
    ['an sRGB value over 3', png(chunk('IHDR', header()), chunk('sRGB', Uint8Array.of(4)), IDAT, chunk('IEND')), 'bad-chunk'],
    ['a physical size unit over 1', png(chunk('IHDR', header()), chunk('pHYs', join(ZEROS(8), Uint8Array.of(2))), IDAT, chunk('IEND')), 'bad-chunk'],
    ['a colour chunk after the palette', png(chunk('IHDR', header()), chunk('PLTE', ZEROS(3)), chunk('gAMA', ZEROS(4)), IDAT, chunk('IEND')), 'chunk-out-of-order'],
    ['a palette after the image data', png(chunk('IHDR', header()), IDAT, chunk('PLTE', ZEROS(3)), chunk('IEND')), 'chunk-out-of-order'],
    ['a second palette', png(chunk('IHDR', header()), chunk('PLTE', ZEROS(3)), chunk('PLTE', ZEROS(3)), IDAT, chunk('IEND')), 'repeated-chunk'],
  ])('refuses %s', (_name, bytes, reason) => {
    expect(checkPng(bytes)).toEqual({ ok: false, reason });
  });

  it('accepts 8-bit RGBA and RGB in one or several image data chunks, and reports the size', () => {
    expect(checkPng(plain())).toEqual({ ok: true, width: 4, height: 4 });
    expect(checkPng(png(chunk('IHDR', header({ colour: 2, width: 8192, height: 2048 })), IDAT, IDAT, IDAT, chunk('IEND')))).toEqual({ ok: true, width: 8192, height: 2048 });
  });

  it('accepts the colour and size chunks of a browser canvas before the image data, and a palette after them', () => {
    const colour = [chunk('sRGB', ZEROS(1)), chunk('gAMA', ZEROS(4)), chunk('cHRM', ZEROS(32)), chunk('pHYs', ZEROS(9)), chunk('PLTE', ZEROS(768))];
    expect(checkPng(png(chunk('IHDR', header()), ...colour, IDAT, chunk('IEND')))).toEqual({ ok: true, width: 4, height: 4 });
  });

  it('judges a PNG of the largest size without reading its image data', () => {
    const largest = png(chunk('IHDR', header({ width: 4096, height: 4096 })), chunk('IDAT', ZEROS(MAX_VIEW_IMAGE_BYTES - 100)), chunk('IEND'));
    expect(largest.length).toBeLessThanOrEqual(MAX_VIEW_IMAGE_BYTES);
    expect(checkPng(largest)).toEqual({ ok: true, width: 4096, height: 4096 });
  });

  it('judges a small file that states the largest size without allocating for it', () => {
    expect(checkPng(png(chunk('IHDR', header({ width: 8192, height: 2048 })), IDAT, chunk('IEND')))).toEqual({ ok: true, width: 8192, height: 2048 });
    expect(checkPng(png(chunk('IHDR', header({ width: 8192, height: 8192 })), IDAT, chunk('IEND')))).toEqual({ ok: false, reason: 'bad-dimensions' });
  });
});

describe('keeping the accepted chunks of a PNG', () => {
  const unwanted = png(chunk('IHDR', header()), chunk('iCCP', PROFILE), chunk('tEXt', new TextEncoder().encode('a\0b')), chunk('sRGB', ZEROS(1)), chunk('iDOT', ZEROS(28)), IDAT, chunk('IEND'));

  it('leaves out every chunk outside the accepted set, keeps the others as they were, and gives a PNG the check accepts', () => {
    expect(checkPng(unwanted)).toEqual({ ok: false, reason: 'chunk-not-allowed' });
    const kept = keepAcceptedPngChunks(unwanted);
    expect(kept).toBeDefined();
    expect(Buffer.from(kept ?? []).equals(Buffer.from(png(chunk('IHDR', header()), chunk('sRGB', ZEROS(1)), IDAT, chunk('IEND'))))).toBe(true);
    expect(checkPng(kept ?? new Uint8Array())).toEqual({ ok: true, width: 4, height: 4 });
  });

  it('leaves a PNG whose only extra is a colour profile byte for byte as it was without it, with the same header and image data, and the check accepts it', () => {
    const without = png(chunk('IHDR', header()), chunk('sRGB', ZEROS(1)), IDAT, chunk('IEND'));
    const withProfile = png(chunk('IHDR', header()), chunk('sRGB', ZEROS(1)), chunk('iCCP', PROFILE), IDAT, chunk('IEND'));
    expect(checkPng(withProfile)).toEqual({ ok: false, reason: 'chunk-not-allowed' });
    const kept = keepAcceptedPngChunks(withProfile);
    expect(Buffer.from(kept ?? []).equals(Buffer.from(without))).toBe(true);
    expect(checkPng(kept ?? new Uint8Array())).toEqual({ ok: true, width: 4, height: 4 });
  });

  it('does not change a PNG that has only accepted chunks', () => {
    expect(Buffer.from(keepAcceptedPngChunks(plain()) ?? []).equals(Buffer.from(plain()))).toBe(true);
  });

  it.each([
    ['bytes that are not a PNG', Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9)],
    ['a chunk that runs past the end', plain().subarray(0, plain().length - 3)],
    ['no bytes', new Uint8Array()],
  ])('gives nothing for %s', (_name, bytes) => {
    expect(keepAcceptedPngChunks(bytes)).toBeUndefined();
  });

  it('does not repair a PNG: a kept chunk with a wrong CRC is still refused by the check', () => {
    const damaged = png(chunk('IHDR', header(), 1), IDAT, chunk('IEND'));
    expect(checkPng(keepAcceptedPngChunks(damaged) ?? new Uint8Array())).toEqual({ ok: false, reason: 'bad-crc' });
  });
});
