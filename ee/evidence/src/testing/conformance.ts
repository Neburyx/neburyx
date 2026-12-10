import { createHash } from 'node:crypto';
import { EvidencePackError, EvidenceUnavailableError, type EvidencePackInput, type EvidencePackStore } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { buildSigned, input } from './pack-fixtures.js';

/** What a store under test gives the suite: a store that is available and empty, an unavailable one, and what to do after each case. */
interface StoreUnderTest {
  readonly store: EvidencePackStore;
  readonly cleanup?: () => Promise<void>;
}

export interface StoreConformanceFactory {
  /** A new, empty, available store. */
  readonly create: () => Promise<StoreUnderTest>;
  /** A store that is unavailable (any reason). */
  readonly createUnavailable: () => Promise<StoreUnderTest>;
}

const FORBIDDEN_MEMBER = /^(update|delete|remove|replace|overwrite|put|set|purge|truncate|clear|rename|move)/i;

async function pack(index: number, createdAtUtc = `2026-12-10T10:00:${String(index % 60).padStart(2, '0')}.000Z`): Promise<{ input: EvidencePackInput; bytes: Uint8Array }> {
  const built = await buildSigned(input({ manifest: { ...input().manifest, investigationId: `inv-${index}` } }));
  return { input: { packId: `pack-${String(index).padStart(3, '0')}`, investigationId: 'inv-1', sourceId: 'alpha', createdBy: 'person-1', createdAtUtc, sha256: built.sha256, sourceIdentityHash: 'c'.repeat(64), policyVersion: '7' }, bytes: Buffer.concat(built.chunks) };
}

const memberNames = (store: object): string[] => {
  const names = new Set<string>();
  for (let object: object | null = store; object !== null && object !== Object.prototype; object = Object.getPrototypeOf(object) as object | null) {
    for (const name of Object.getOwnPropertyNames(object)) if (name !== 'constructor' && typeof (store as Record<string, unknown>)[name] === 'function') names.add(name);
  }
  return [...names];
};


/** The duplicate rule: a second append of an id is refused, with the same bytes or others, and the stored pack and its record stay as they were. Exported so that a test can show a store that overwrites fails it. */
export async function checkDuplicateRefused(store: EvidencePackStore): Promise<void> {
  const first = await pack(1);
  const other = await pack(2);
  const record = await store.append(first.input, [first.bytes]);
  await expect(store.append(first.input, [first.bytes])).rejects.toMatchObject({ name: 'EvidencePackError', code: 'duplicate' });
  await expect(store.append({ ...first.input, sha256: other.input.sha256 }, [other.bytes])).rejects.toMatchObject({ name: 'EvidencePackError', code: 'duplicate' });
  const read = await store.read(first.input.packId);
  expect(read?.record).toEqual(record);
  expect(Buffer.from(read?.bytes ?? new Uint8Array()).equals(Buffer.from(first.bytes))).toBe(true);
  expect((await store.list({ limit: 10 })).packs).toHaveLength(1);
}

/** The member rule: a store has no member named for an update or a removal. Exported so that a test can show a store with a `delete` fails it. */
export function checkNoRemovalMember(store: EvidencePackStore): Promise<void> {
  expect(memberNames(store).filter((name) => FORBIDDEN_MEMBER.test(name))).toEqual([]);
  return Promise.resolve();
}

/** The rules every evidence pack store must keep; written against the interface alone, so the local store and a later object store are held to the same ones. */
export function runStoreConformance(label: string, factory: StoreConformanceFactory): void {
  const withStore = async (body: (store: EvidencePackStore) => Promise<void>): Promise<void> => {
    const held = await factory.create();
    try {
      await body(held.store);
    } finally {
      await held.cleanup?.();
    }
  };

  describe(`the evidence pack store conformance suite: ${label}`, () => {
    it('appends a pack and reads it back byte for byte, with its size and hash in the record, and lists it', async () => {
      await withStore(async (store) => {
        const { input: given, bytes } = await pack(1);
        const record = await store.append(given, [bytes.slice(0, 10), bytes.slice(10)]);
        expect(record).toEqual({ ...given, sizeBytes: bytes.byteLength, zipSha256: createHash('sha256').update(bytes).digest('hex') });
        const read = await store.read(given.packId);
        expect(read?.record).toEqual(record);
        expect(Buffer.from(read?.bytes ?? new Uint8Array()).equals(Buffer.from(bytes))).toBe(true);
        expect((await store.list({ limit: 10 })).packs).toEqual([record]);
      });
    });

    it('refuses a second append of the same id, with the same bytes or others, and leaves the stored pack as it was', async () => {
      await withStore(checkDuplicateRefused);
    });

    it('runs the step of an append with the stored record, keeps the pack when the step resolves and keeps nothing when it rejects', async () => {
      await withStore(async (store) => {
        const kept = await pack(1);
        const seen: string[] = [];
        const record = await store.append(kept.input, [kept.bytes], (stored) => {
          seen.push(stored.packId);
          return Promise.resolve();
        });
        expect(seen).toEqual([kept.input.packId]);
        expect((await store.read(kept.input.packId))?.record).toEqual(record);
        const refused = await pack(2);
        const failure = new Error('the step failed');
        await expect(store.append(refused.input, [refused.bytes], () => Promise.reject(failure))).rejects.toBe(failure);
        await expect(store.read(refused.input.packId)).resolves.toBeUndefined();
        expect((await store.list({ limit: 10 })).packs.map((listed) => listed.packId)).toEqual([kept.input.packId]);
        // the id is free again: the same pack can be appended
        await expect(store.append(refused.input, [refused.bytes])).resolves.toMatchObject({ packId: refused.input.packId });
      });
    });

    it('reads the record of a stored pack alone, with the identity, the policy version and the hash of the whole file', async () => {
      await withStore(async (store) => {
        const { input: given, bytes } = await pack(1);
        const stored = await store.append(given, [bytes]);
        await expect(store.readRecord(given.packId)).resolves.toEqual(stored);
        expect(stored).toMatchObject({ sourceIdentityHash: given.sourceIdentityHash, policyVersion: given.policyVersion, zipSha256: createHash('sha256').update(bytes).digest('hex') });
        await expect(store.readRecord('pack-404')).resolves.toBeUndefined();
        await expect(store.readRecord('../etc')).rejects.toMatchObject({ code: 'invalid-id' });
      });
    });

    it('refuses an append with no source identity or no policy version', async () => {
      await withStore(async (store) => {
        const { input: given, bytes } = await pack(1);
        for (const change of [{ sourceIdentityHash: '' }, { policyVersion: '' }, { sourceIdentityHash: null }, { policyVersion: null }, { sourceIdentityHash: undefined }]) {
          await expect(store.append({ ...given, ...change } as unknown as EvidencePackInput, [bytes])).rejects.toMatchObject({ code: 'invalid-input' });
        }
        expect((await store.list({ limit: 10 })).packs).toEqual([]);
      });
    });

    it('has no member that updates a pack or removes one', async () => {
      await withStore(checkNoRemovalMember);
    });

    it('refuses an append whose hash is not the hash of its pack, or whose time is not an ISO time with milliseconds, before anything is written', async () => {
      await withStore(async (store) => {
        const { input: given, bytes } = await pack(1);
        await expect(store.append({ ...given, sha256: 'b'.repeat(64) }, [bytes])).rejects.toMatchObject({ name: 'EvidencePackError', code: 'invalid-input' });
        for (const createdAtUtc of ['2026-12-10T10:00:00Z', '2026-12-10T10:00:00.123456Z', '2026-12-10T12:00:00.000+02:00', '']) {
          await expect(store.append({ ...given, createdAtUtc }, [bytes])).rejects.toMatchObject({ code: 'invalid-input' });
        }
        expect((await store.list({ limit: 10 })).packs).toEqual([]);
        await expect(store.read(given.packId)).resolves.toBeUndefined();
      });
    });

    it('rejects every operation but availability with EvidenceUnavailableError when unavailable', async () => {
      const held = await factory.createUnavailable();
      try {
        const { input: given, bytes } = await pack(1);
        expect(held.store.availability().available).toBe(false);
        for (const call of [() => held.store.append(given, [bytes]), () => held.store.read(given.packId), () => held.store.readRecord(given.packId), () => held.store.list({ limit: 5 })]) {
          await expect(call()).rejects.toBeInstanceOf(EvidenceUnavailableError);
        }
      } finally {
        await held.cleanup?.();
      }
    });

    it('answers absent, not an error, for an id that is not stored', async () => {
      await withStore(async (store) => {
        await expect(store.read('pack-404')).resolves.toBeUndefined();
      });
    });

    it.each([['empty', ''], ['a path', '../x/y'], ['101 characters', 'x'.repeat(101)], ['status', 'status']])('refuses an id that is %s on append and on read, before anything is written', async (_name, packId) => {
      await withStore(async (store) => {
        const { input: given, bytes } = await pack(1);
        await expect(store.append({ ...given, packId }, [bytes])).rejects.toBeInstanceOf(EvidencePackError);
        await expect(store.read(packId)).rejects.toBeInstanceOf(EvidencePackError);
        expect((await store.list({ limit: 10 })).packs).toEqual([]);
      });
    });

    it('lists only the packs of the person asked for, with and without an investigation, in order and across pages', async () => {
      await withStore(async (store) => {
        for (let index = 0; index < 9; index += 1) {
          const made = await pack(index, `2026-12-10T10:00:0${Math.floor(index / 2)}.000Z`);
          await store.append({ ...made.input, createdBy: index % 3 === 0 ? 'person-2' : 'person-1', investigationId: index < 5 ? 'inv-1' : 'inv-2' }, [made.bytes]);
        }
        const idsOf = async (query: Parameters<EvidencePackStore['list']>[0]): Promise<string[]> => {
          const seen: string[] = [];
          let cursor: string | undefined;
          do {
            const page = await store.list({ ...query, ...(cursor === undefined ? {} : { cursor }) });
            seen.push(...page.packs.map((record) => record.packId));
            cursor = page.nextCursor;
          } while (cursor !== undefined);
          return seen;
        };
        const everyone = await idsOf({ limit: 2 });
        const mine = await idsOf({ limit: 2, createdBy: 'person-1' });
        expect(mine).toEqual(everyone.filter((id) => ![0, 3, 6].includes(Number(id.slice(5)))));
        const mineHere = await idsOf({ limit: 2, createdBy: 'person-1', investigationId: 'inv-2' });
        expect(mineHere.sort()).toEqual(['pack-005', 'pack-007', 'pack-008']);
        expect(await idsOf({ limit: 5, createdBy: 'nobody' })).toEqual([]);
      });
    });

    it('records a finding once for a pack, reports it for that pack alone, and takes no more ids than a page', async () => {
      await withStore(async (store) => {
        const one = await pack(1);
        const two = await pack(2);
        await store.append(one.input, [one.bytes]);
        await store.append(two.input, [two.bytes]);
        expect([...(await store.findings(['pack-001', 'pack-002']))]).toEqual([]);
        await store.recordFinding('pack-001');
        await store.recordFinding('pack-001');
        expect([...(await store.findings(['pack-001', 'pack-002', 'pack-999']))]).toEqual(['pack-001']);
        expect([...(await store.findings([]))]).toEqual([]);
        await expect(store.findings(Array.from({ length: 101 }, (_, index) => `p-${index}`))).rejects.toMatchObject({ code: 'invalid-input' });
        await expect(store.recordFinding('../x')).rejects.toMatchObject({ code: 'invalid-id' });
      });
    });

    it('lists newest first with ties by id, pages with a cursor that skips and repeats nothing, and refuses a tampered cursor', async () => {
      await withStore(async (store) => {
        const expected: string[] = [];
        for (let index = 0; index < 25; index += 1) {
          const made = await pack(index, `2026-12-10T10:00:${String(Math.floor(index / 2)).padStart(2, '0')}.000Z`);
          await store.append(made.input, [made.bytes]);
          expected.push(made.input.packId);
        }
        const order = [...expected].sort((a, b) => {
          const stamp = (id: string): number => Math.floor(Number(id.slice(5)) / 2);
          return stamp(a) === stamp(b) ? (a < b ? -1 : 1) : stamp(b) - stamp(a);
        });
        const seen: string[] = [];
        let cursor: string | undefined;
        let first: string | undefined;
        do {
          const page = await store.list({ limit: 10, ...(cursor === undefined ? {} : { cursor }) });
          expect(page.packs.length).toBeLessThanOrEqual(10);
          seen.push(...page.packs.map((record) => record.packId));
          cursor = page.nextCursor;
          first ??= cursor;
        } while (cursor !== undefined);
        expect(seen).toEqual(order);
        expect(first).toBeDefined();
        for (const bad of [`x${first ?? ''}`, 'not-a-cursor', `${first ?? ''}AAAA`]) {
          await expect(store.list({ limit: 10, cursor: bad })).rejects.toMatchObject({ name: 'EvidencePackError', code: 'invalid-cursor' });
        }
      });
    });
  });
}
