import { describe, expect, it } from 'vitest';
import { isIntact } from './local-store.js';
import { readPack } from './read-pack.js';
import { createSamplePack } from './testing/index.js';
import { zipChunks } from './zip.js';

const rebuilt = (bytes: Uint8Array, change: (files: { name: string; bytes: Uint8Array }[]) => { name: string; bytes: Uint8Array }[]): Uint8Array =>
  Buffer.concat(zipChunks(change(readPack(bytes).files.map((file) => ({ name: file.name, bytes: file.bytes })))));

describe('isIntact', () => {
  it('accepts a pack as built and refuses a changed file, a duplicated file and a wrong hash', async () => {
    const { bytes, sha256 } = await createSamplePack();
    expect(isIntact(bytes, sha256)).toBe(true);
    expect(isIntact(bytes, 'b'.repeat(64))).toBe(false);
    const payload = readPack(bytes).files.filter((file) => !file.name.startsWith('SHA256SUMS'));
    const first = payload[0];
    const last = payload[payload.length - 1];
    expect(first && last && first.name !== last.name).toBe(true);
    if (first === undefined || last === undefined) return;
    expect(isIntact(rebuilt(bytes, (files) => files.map((file) => (file.name === first.name ? { ...file, bytes: Buffer.from('changed') } : file))), sha256)).toBe(false);
    expect(isIntact(rebuilt(bytes, (files) => files.map((file) => (file.name === last.name ? { name: first.name, bytes: first.bytes } : file))), sha256)).toBe(false);
  });
});
