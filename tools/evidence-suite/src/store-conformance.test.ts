import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EvidenceUnavailableReason } from '@neburyx/contracts';
import { checkDuplicateRefused, checkNoRemovalMember, createStubEvidencePackStore, runStoreConformance } from '@neburyx/ee-evidence/testing';
import { describe, expect, it } from 'vitest';
import { createMemoryBucket, createObjectStoreOver } from './testing/object-store.js';

const REASONS: readonly EvidenceUnavailableReason[] = ['not-configured', 'key-not-configured', 'store-not-configured', 'not-in-this-edition'];

runStoreConformance('the stub store', { create: () => Promise.resolve({ store: createStubEvidencePackStore() }), createUnavailable: () => Promise.resolve({ store: createStubEvidencePackStore({ unavailable: 'not-configured' }) }) });

runStoreConformance('an object store written from the interface and a bucket', {
  create: () => Promise.resolve({ store: createObjectStoreOver(createMemoryBucket()) }),
  createUnavailable: () => Promise.resolve({ store: createObjectStoreOver(createMemoryBucket(), { unavailable: 'store-not-configured' }) }),
});

describe('the object store', () => {
  it.each(REASONS)('says it is unavailable for %s, rejects every operation but availability and writes nothing', async (reason) => {
    const bucket = createMemoryBucket();
    const store = createObjectStoreOver(bucket, { unavailable: reason });
    expect(store.availability()).toEqual({ available: false, reason });
    const rejects = { name: 'EvidenceUnavailableError' };
    await expect(store.append({ packId: 'p-1', investigationId: 'i', sourceId: 's', createdBy: 'c', createdAtUtc: '2026-12-10T10:00:00.000Z', sha256: 'a'.repeat(64), sourceIdentityHash: 'b'.repeat(64), policyVersion: 'p-1' }, [])).rejects.toMatchObject(rejects);
    await expect(store.read('p-1')).rejects.toMatchObject(rejects);
    await expect(store.list({ limit: 5 })).rejects.toMatchObject(rejects);
    expect(bucket.size()).toBe(0);
  });
});

describe('the conformance checks on the object store', () => {
  it('fail for a store that has a member that removes a pack and for one whose second append of an id overwrites', async () => {
    await expect(checkDuplicateRefused(createObjectStoreOver(createMemoryBucket()))).resolves.toBeUndefined();
    expect(() => checkNoRemovalMember({ ...createObjectStoreOver(createMemoryBucket()), remove: () => Promise.resolve() } as never)).toThrow();
    const objects = new Map<string, Uint8Array>();
    const overwriting = createObjectStoreOver({
      putIfAbsent: (key, body) => {
        objects.set(key, body.slice());
        return Promise.resolve(true);
      },
      get: (key) => Promise.resolve(objects.get(key)),
      keys: (prefix) => Promise.resolve([...objects.keys()].filter((key) => key.startsWith(prefix)).sort()),
    });
    await expect(checkDuplicateRefused(overwriting)).rejects.toThrow();
  });
});

describe('the conformance suite', () => {
  it('is written against the interface alone: it imports only the contracts, the hash of the platform, the test runner and its own fixtures', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(resolve(here, '../../../ee/evidence/src/testing/conformance.ts'), 'utf8');
    const specifiers = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]);
    expect(specifiers.sort()).toEqual(['./pack-fixtures.js', '@neburyx/contracts', 'node:crypto', 'vitest']);
  });
});
