import { generateKeyPairSync } from 'node:crypto';
import { EvidencePackError, PACK_FILE_NAMES, type EvidencePackRecord } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { buildPack } from './build-pack.js';
import { checksumsText } from './checksums.js';
import { openStoredPack } from './open-stored-pack.js';
import { createLocalSigner } from './signer.js';
import { buildSigned, entriesOfBuilt, input, joinChunks, testSigner, withEntry, withoutEntry, zipEntries } from './testing/pack-fixtures.js';

const recordOf = (sha256: string, bytes: Uint8Array, overrides: Partial<EvidencePackRecord> = {}): EvidencePackRecord => ({
  packId: 'pack-1',
  investigationId: 'inv-1',
  sourceId: 'alpha',
  createdBy: 'person-1',
  createdAtUtc: '2026-12-09T10:00:00.000Z',
  sizeBytes: bytes.byteLength,
  sha256,
  zipSha256: 'f'.repeat(64),
  sourceIdentityHash: 'c'.repeat(64),
  policyVersion: '7',
  ...overrides,
});
/** A store that holds one record and its bytes, as a store that has already checked them against the record. */
const holding = (record: EvidencePackRecord, bytes: Uint8Array) => ({ read: async () => ({ record, bytes }) });
const open = (bytes: Uint8Array, sha256: string, signer = testSigner, overrides: Partial<EvidencePackRecord> = {}) => openStoredPack(holding(recordOf(sha256, bytes, overrides), bytes), signer, 'pack-1');
const refused = async (promise: Promise<unknown>) => expect(promise).rejects.toMatchObject({ code: 'integrity' });

const untouched = async () => {
  const built = await buildSigned(input());
  return { built, bytes: joinChunks(built.chunks), entries: entriesOfBuilt(built) };
};
const SIGNATURE = PACK_FILE_NAMES.signature;

describe('opening a stored pack', () => {
  it('returns an untouched pack with its record, its manifest and its bytes', async () => {
    const { built, bytes } = await untouched();
    const opened = await open(bytes, built.sha256);
    expect(opened).toMatchObject({ record: { packId: 'pack-1' }, manifest: { packId: 'pack-1', investigationId: 'inv-1', sourceId: 'alpha' } });
    expect(opened?.bytes).toEqual(bytes);
  });

  it('opens a pack captured under a rule with that version on its record, and as damaged with the version of another rule or of none', async () => {
    const stated = 'investigator.g2.s0.m1.r0123456789abcdef';
    const built = await buildSigned(input({ manifest: { ...input().manifest, policy: { ...input().manifest.policy, version: stated } } }));
    const bytes = joinChunks(built.chunks);
    expect(await open(bytes, built.sha256, testSigner, { policyVersion: stated })).toMatchObject({ manifest: { formatVersion: 2, policy: { version: stated } } });
    await refused(open(bytes, built.sha256, testSigner, { policyVersion: 'investigator.g2.s0.m1.rfedcba9876543210' }));
    await refused(open(bytes, built.sha256, testSigner, { policyVersion: 'investigator.g2.s0.m1' }));
  });

  it('opens a pack captured under personal marks with that version on its record, and as damaged with the version of other marks or of none', async () => {
    const stated = 'investigator.g2.s0.m1.p0123456789abcdef';
    const built = await buildSigned(input({ manifest: { ...input().manifest, policy: { ...input().manifest.policy, version: stated } } }));
    const bytes = joinChunks(built.chunks);
    expect(await open(bytes, built.sha256, testSigner, { policyVersion: stated })).toMatchObject({ manifest: { formatVersion: 2, policy: { version: stated } } });
    await refused(open(bytes, built.sha256, testSigner, { policyVersion: 'investigator.g2.s0.m1.pfedcba9876543210' }));
    await refused(open(bytes, built.sha256, testSigner, { policyVersion: 'investigator.g2.s0.m1' }));
  });

  it('returns nothing when the record is gone', async () => {
    expect(await openStoredPack({ read: async () => undefined }, testSigner, 'pack-1')).toBeUndefined();
  });

  it('passes on the refusal of the store for a file that does not match its record, as damaged', async () => {
    await expect(openStoredPack({ read: () => Promise.reject(new EvidencePackError('integrity')) }, testSigner, 'pack-1')).rejects.toBeInstanceOf(EvidencePackError);
  });

  it('refuses a flipped payload byte, a truncated file, a file that grew and the bytes of nothing', async () => {
    const { built, bytes } = await untouched();
    const flipped = Buffer.from(bytes);
    flipped[Math.floor(flipped.length / 3)] ^= 0xff;
    await refused(open(flipped, built.sha256));
    await refused(open(bytes.slice(0, bytes.length - 40), built.sha256));
    await refused(open(Buffer.concat([bytes, Buffer.from('tail')]), built.sha256));
    await refused(open(new Uint8Array(), built.sha256));
  });

  it('refuses a changed payload with the original checksum list, a missing signature, a missing file and an invalid manifest', async () => {
    const { built, entries } = await untouched();
    await refused(open(zipEntries(withEntry(entries, PACK_FILE_NAMES.elements, 'changed\n')), built.sha256));
    await refused(open(zipEntries(withoutEntry(entries, SIGNATURE)), built.sha256));
    await refused(open(zipEntries(withoutEntry(entries, PACK_FILE_NAMES.queries)), built.sha256));
    const invalid = withEntry(entries, PACK_FILE_NAMES.manifest, '{"not":"a manifest"}');
    await refused(open(zipEntries(withEntry(invalid, PACK_FILE_NAMES.checksums, checksumsText(invalid.filter((entry) => entry.name !== PACK_FILE_NAMES.checksums && entry.name !== SIGNATURE)))), built.sha256));
  });

  it('refuses a valid pack of another pack, investigation or source than the record names', async () => {
    const other = await buildSigned(input({ manifest: { ...input().manifest, packId: 'pack-2' } }));
    await refused(open(joinChunks(other.chunks), other.sha256));
    const elsewhere = await buildSigned(input({ manifest: { ...input().manifest, investigationId: 'inv-2' } }));
    await refused(open(joinChunks(elsewhere.chunks), elsewhere.sha256));
    const otherSource = await buildSigned(input({ manifest: { ...input().manifest, sourceId: 'beta' } }));
    await refused(open(joinChunks(otherSource.chunks), otherSource.sha256));
  });

  it('refuses a signature of another length, and an altered signature of the current key', async () => {
    const { built, entries } = await untouched();
    const signature = Buffer.from(entries.find((entry) => entry.name === SIGNATURE)?.bytes ?? []);
    await refused(open(zipEntries(withEntry(entries, SIGNATURE, signature.subarray(0, 63))), built.sha256));
    const altered = Buffer.from(signature);
    altered[0] ^= 0x01;
    await refused(open(zipEntries(withEntry(entries, SIGNATURE, altered)), built.sha256));
  });
});

describe('opening a pack signed with a key the server no longer holds', () => {
  const rotated = createLocalSigner(generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
  const signedByOld = async () => {
    const built = await buildPack(input(), testSigner);
    return { built, entries: entriesOfBuilt(built), bytes: joinChunks(built.chunks) };
  };

  it('returns it untouched, and the key is not what makes it damaged', async () => {
    const { built, bytes } = await signedByOld();
    expect((await open(bytes, built.sha256, rotated))?.manifest.signingKeyId).toBe(testSigner.keyId);
  });

  it('refuses it with any other change, a missing signature, one of another length and a changed payload included', async () => {
    const { built, entries } = await signedByOld();
    await refused(open(zipEntries(withoutEntry(entries, SIGNATURE)), built.sha256, rotated));
    await refused(open(zipEntries(withEntry(entries, SIGNATURE, Buffer.alloc(10))), built.sha256, rotated));
    await refused(open(zipEntries(withEntry(entries, PACK_FILE_NAMES.elements, 'changed\n')), built.sha256, rotated));
  });

  it('refuses the same alterations with the current key', async () => {
    const { built, entries } = await untouched();
    await refused(open(zipEntries(withoutEntry(entries, SIGNATURE)), built.sha256));
    await refused(open(zipEntries(withEntry(entries, PACK_FILE_NAMES.elements, 'changed\n')), built.sha256));
  });
});
