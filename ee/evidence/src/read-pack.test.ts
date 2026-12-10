import { describe, expect, it } from 'vitest';
import { buildSigned, input } from './testing/pack-fixtures.js';
import { readPack } from './read-pack.js';
import { PackZipError } from './zip.js';

const bytes = Buffer.concat((await buildSigned(input())).chunks);
const codeOf = (action: () => unknown): string | undefined => {
  try {
    action();
  } catch (error) {
    return error instanceof PackZipError ? error.code : 'other';
  }
  return undefined;
};

describe('reading a pack back', () => {
  it('returns the files in the zip order and the pack hash the builder gave', async () => {
    const built = await buildSigned(input());
    const read = readPack(Buffer.concat(built.chunks));
    expect(read.files.map((file) => file.name)).toEqual(['manifest.json', 'elements.jsonl', 'evidence.jsonl', 'queries.jsonl', 'SHA256SUMS', 'SHA256SUMS.sig']);
    expect(read.sha256).toBe(built.sha256);
  });

  it.each([
    ['empty input', Buffer.alloc(0)],
    ['a cut-short zip', bytes.subarray(0, bytes.length - 10)],
    ['a wrong signature', Buffer.concat([bytes.subarray(0, bytes.length - 22), Buffer.alloc(22)])],
    ['text', Buffer.from('not a zip at all, but long enough to hold an end record')],
  ])('refuses %s as not a zip', (_name, input) => {
    expect(codeOf(() => readPack(input))).toBe('not-a-zip');
  });

  it('refuses an entry whose byte was changed', () => {
    const changed = Buffer.from(bytes);
    changed[50] = (changed[50] ?? 0) ^ 0xff;
    expect(codeOf(() => readPack(changed))).toBe('entry-damaged');
  });

  it('refuses an entry whose stored size differs from its header', () => {
    const changed = Buffer.from(bytes);
    changed.writeUInt32LE(changed.readUInt32LE(22) + 1, 22);
    expect(codeOf(() => readPack(changed))).toBe('entry-damaged');
  });

  describe('a zip that hides or changes something', () => {
    const END = 22;
    const directoryStart = bytes.readUInt32LE(bytes.length - END + 16);
    const refused = (changed: Buffer): void => {
      expect(['not-a-zip', 'entry-damaged']).toContain(codeOf(() => readPack(changed)));
    };

    it('refuses bytes smuggled between two entries', () => {
      const firstEnd = 30 + 'manifest.json'.length + bytes.readUInt32LE(18);
      const gap = Buffer.from('smuggled');
      const changed = Buffer.concat([bytes.subarray(0, firstEnd), gap, bytes.subarray(firstEnd)]);
      const end = changed.length - END;
      changed.writeUInt32LE(changed.readUInt32LE(end + 16) + gap.length, end + 16);
      let record = directoryStart + gap.length;
      for (let index = 0; index < changed.readUInt16LE(end + 10); index += 1) {
        if (index > 0) changed.writeUInt32LE(changed.readUInt32LE(record + 42) + gap.length, record + 42);
        record += 46 + changed.readUInt16LE(record + 28);
      }
      expect(codeOf(() => readPack(changed))).toBe('not-a-zip');
    });

    it('refuses a directory record that the end record does not count', () => {
      const directory = bytes.subarray(directoryStart, bytes.length - END);
      const end = Buffer.from(bytes.subarray(bytes.length - END));
      end.writeUInt32LE(directory.length * 2, 12);
      refused(Buffer.concat([bytes.subarray(0, directoryStart), directory, directory, end]));
    });

    it('refuses a local name that differs from the directory', () => {
      const changed = Buffer.from(bytes);
      changed[30] = (changed[30] ?? 0) ^ 0x01;
      expect(codeOf(() => readPack(changed))).toBe('entry-damaged');
    });

    it('refuses a local compressed size that differs from the directory', () => {
      const changed = Buffer.from(bytes);
      changed.writeUInt32LE(changed.readUInt32LE(18) + 1, 18);
      expect(codeOf(() => readPack(changed))).toBe('entry-damaged');
    });
  });
});
