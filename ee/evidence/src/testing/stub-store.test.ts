import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as main from '../index.js';
import { checkDuplicateRefused, checkNoRemovalMember, runStoreConformance } from './conformance.js';
import { createStubEvidencePackStore } from './stub-store.js';

runStoreConformance('the stub', { create: async () => ({ store: createStubEvidencePackStore() }), createUnavailable: async () => ({ store: createStubEvidencePackStore({ unavailable: 'not-configured' }) }) });

describe('the testing entry', () => {
  it('is a subpath of the package and not part of the main entry', () => {
    const exports = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { exports: Record<string, unknown> }).exports;
    expect(Object.keys(exports)).toEqual(['.', './testing']);
    expect(Object.keys(main)).not.toContain('runStoreConformance');
    expect(Object.keys(main)).not.toContain('createStubEvidencePackStore');
  });

  it('the suite\'s duplicate check fails for a store that overwrites a pack, and its member check for a store that adds delete (canaries)', async () => {
    const real = createStubEvidencePackStore();
    await expect(checkDuplicateRefused(createStubEvidencePackStore())).resolves.toBeUndefined();
    const held = new Map<string, Awaited<ReturnType<typeof real.read>>>();
    const overwriting: typeof real = {
      ...real,
      append: async (given, chunks) => {
        const parts: Uint8Array[] = [];
        for await (const chunk of chunks) parts.push(chunk);
        const bytes = Buffer.concat(parts);
        const record = { ...given, sizeBytes: bytes.byteLength, zipSha256: null };
        held.set(given.packId, { record, bytes });
        return record;
      },
      read: async (id) => held.get(id),
      readRecord: async (id) => held.get(id)?.record,
      list: async () => ({ packs: [...held.values()].flatMap((entry) => (entry === undefined ? [] : [entry.record])) }),
    };
    await expect(checkDuplicateRefused(overwriting)).rejects.toThrow();
    expect(() => checkNoRemovalMember({ ...createStubEvidencePackStore(), delete: () => Promise.resolve() } as never)).toThrow();
  });
});
