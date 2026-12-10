import { describe, expect, it } from 'vitest';
import type { BuiltPack } from './build-pack.js';
import { buildSigned, input, node } from './testing/pack-fixtures.js';
import { readPack } from './read-pack.js';

const filesOf = (pack: BuiltPack) => new Map(readPack(Buffer.concat(pack.chunks)).files.map((file) => [file.name, Buffer.from(file.bytes).toString('utf8')]));

describe('a pack built twice', () => {
  it('is the same bytes and the same hash for the same inputs', async () => {
    const one = await buildSigned(input());
    const two = await buildSigned(input());
    expect(Buffer.concat(one.chunks).equals(Buffer.concat(two.chunks))).toBe(true);
    expect(one.sha256).toBe(two.sha256);
  });

  it('differs only in the manifest, the sums and the hash when the pack id and the times differ', async () => {
    const base = input();
    const other = { ...base, manifest: { ...base.manifest, packId: 'pack-2', capturedAtUtc: '2027-01-01T00:00:00Z', captureWindow: { from: '2027-01-01T00:00:00Z', to: '2027-01-01T00:01:00Z' } } };
    const one = await buildSigned(base);
    const two = await buildSigned(other);
    const a = filesOf(one);
    const b = filesOf(two);
    for (const name of ['elements.jsonl', 'evidence.jsonl', 'queries.jsonl']) expect(a.get(name)).toBe(b.get(name));
    for (const name of ['manifest.json', 'SHA256SUMS', 'SHA256SUMS.sig']) expect(a.get(name)).not.toBe(b.get(name));
    expect(one.sha256).not.toBe(two.sha256);
  });

  it('writes sorted keys at any depth, so a nested value in another order is the same hash', async () => {
    const forward = { z: 1, a: { y: [1, { d: 1, c: 2 }], b: 2 } };
    const backward = { a: { b: 2, y: [1, { c: 2, d: 1 }] }, z: 1 };
    const one = await buildSigned(input({ elements: [{ kind: 'node', element: node('g-1', forward) }] }));
    const two = await buildSigned(input({ elements: [{ kind: 'node', element: node('g-1', backward) }] }));
    expect(one.sha256).toBe(two.sha256);
  });

  it('keeps a key named __proto__ in a nested value', async () => {
    const nested: unknown = JSON.parse('{"b":1,"__proto__":{"c":2}}');
    const text = Buffer.from(readPack(Buffer.concat((await buildSigned(input({ elements: [{ kind: 'node', element: node('g-1', nested) }] }))).chunks)).files[1]?.bytes ?? []).toString('utf8');
    expect(text).toContain('"value":{"__proto__":{"c":2},"b":1}');
  });

  it('ends every line with one newline', async () => {
    const files = filesOf(await buildSigned(input()));
    for (const name of ['elements.jsonl', 'evidence.jsonl', 'queries.jsonl']) {
      const text = files.get(name) ?? '';
      expect(text.endsWith('\n')).toBe(true);
      expect(text.endsWith('\n\n')).toBe(false);
      expect(text.split('\n').slice(0, -1).every((line) => line.startsWith('{'))).toBe(true);
    }
  });

  it('gives every local and directory header the fixed time, no extra field and no comment', async () => {
    const bytes = Buffer.concat((await buildSigned(input())).chunks);
    const end = bytes.length - 22;
    const total = bytes.readUInt16LE(end + 10);
    let local = 0;
    let central = bytes.readUInt32LE(end + 16);
    for (let index = 0; index < total; index += 1) {
      expect([bytes.readUInt16LE(local + 10), bytes.readUInt16LE(local + 12), bytes.readUInt16LE(local + 28)]).toEqual([0, 0x0021, 0]);
      expect([bytes.readUInt16LE(central + 12), bytes.readUInt16LE(central + 14), bytes.readUInt16LE(central + 30), bytes.readUInt16LE(central + 32)]).toEqual([0, 0x0021, 0, 0]);
      local += 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt32LE(local + 18);
      central += 46 + bytes.readUInt16LE(central + 28);
    }
    expect(bytes.readUInt16LE(end + 20)).toBe(0);
  });
});
