import { crc32 } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { findingLinesOf } from './testing/damage.js';
import { filesOf, runVerifier, textOf, zipped } from './testing/pack-tools.js';
import { el, removeWebRoot, startSuite } from './testing/rig.js';

afterAll(removeWebRoot);

const chunk = (type: string, data: Uint8Array = new Uint8Array()): Uint8Array => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)) >>> 0);
  return out;
};
const header = new Uint8Array(13);
new DataView(header.buffer).setUint32(0, 2);
new DataView(header.buffer).setUint32(4, 2);
header.set([8, 6, 0, 0, 0], 8);
const picture = Buffer.concat([Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), chunk('IHDR', header), chunk('IDAT', Uint8Array.of(1, 2, 3)), chunk('IEND')]);

const view = { entities: [el('widget', 'W-1')] };
const withPicture = async () => {
  const suite = await startSuite();
  const { bytes } = await suite.captured({ ...view, viewImage: picture.toString('base64') });
  return { suite, bytes };
};
const sumsListing = (pack: Uint8Array): string => textOf(pack, 'SHA256SUMS');

describe('a pack made with the picture of the view', () => {
  it('holds view.png as it was sent, lists it in the sums and passes verify-pack saying the picture is present', async () => {
    const { suite, bytes } = await withPicture();
    expect(Buffer.compare(Buffer.from(filesOf(bytes).find((file) => file.name === 'view.png')?.bytes ?? []), picture)).toBe(0);
    expect(sumsListing(bytes)).toContain('  view.png');
    const verdict = await runVerifier(bytes, suite.publicKeyPem);
    expect(verdict.exit).toBe(0);
    expect(verdict.stdout).toContain('view image: present');
    await suite.rig.stop();
  });

  it('fails verify-pack naming view.png as changed when one byte of it is changed and the zip rebuilt', async () => {
    const { suite, bytes } = await withPicture();
    const changed = zipped(filesOf(bytes).map((file) => (file.name === 'view.png' ? { name: file.name, bytes: Buffer.concat([file.bytes.subarray(0, 20), Uint8Array.of((file.bytes[20] ?? 0) ^ 1), file.bytes.subarray(21)]) } : file)));
    const verdict = await runVerifier(changed, suite.publicKeyPem);
    expect(verdict.exit).toBe(1);
    expect(findingLinesOf(verdict.stdout).some(([code, sentence]) => code === 'file-changed' && sentence.includes('"view.png"'))).toBe(true);
    await suite.rig.stop();
  });

  it('fails verify-pack naming view.png as missing when it is removed', async () => {
    const { suite, bytes } = await withPicture();
    const verdict = await runVerifier(zipped(filesOf(bytes).filter((file) => file.name !== 'view.png')), suite.publicKeyPem);
    expect(verdict.exit).toBe(1);
    expect(findingLinesOf(verdict.stdout).some(([code, sentence]) => code === 'file-missing' && sentence.includes('"view.png"'))).toBe(true);
    await suite.rig.stop();
  });
});

describe('a pack made without the picture of the view', () => {
  it('holds no view.png, its manifest says the picture is absent and verify-pack passes saying so', async () => {
    const suite = await startSuite();
    const { bytes } = await suite.captured(view);
    expect(filesOf(bytes).some((file) => file.name === 'view.png')).toBe(false);
    expect(JSON.parse(textOf(bytes, 'manifest.json'))).toMatchObject({ absent: [{ path: 'view.png', reason: 'not-drawn' }] });
    expect(sumsListing(bytes)).not.toContain('view.png');
    const verdict = await runVerifier(bytes, suite.publicKeyPem);
    expect(verdict.exit).toBe(0);
    expect(verdict.stdout).toContain('view image: absent');
    await suite.rig.stop();
  });
});
