import { createHash } from 'node:crypto';
import { evidencePackSummarySchema } from '@neburyx/contracts';
import { checksumsText } from '@neburyx/ee-evidence';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createMemoryBucket, createObjectStoreOver } from './testing/object-store.js';
import { filesOf, runVerifier, textOf, zipped } from './testing/pack-tools.js';
import { el, removeWebRoot, startSuite } from './testing/rig.js';
import { spyOver } from './testing/spy-store.js';
import { createStubEvidencePackStore } from '@neburyx/ee-evidence/testing';

afterAll(removeWebRoot);

const view = { entities: [el('widget', 'W-1'), el('widget', 'W-2')] };
const downloadUrl = (packId: string): string => `/v1/evidence-packs/${packId}/download`;
const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

const changedByte = (bytes: Uint8Array): Uint8Array => {
  const copy = Buffer.from(bytes);
  copy[copy.length - 1] = (copy[copy.length - 1] ?? 0) ^ 0x01;
  return copy;
};

/** A changed file with the sums rewritten for it and the old signature kept: only the signature and the stored hashes can catch it. */
const rebuiltWithChange = (bytes: Uint8Array): Uint8Array => {
  const entries = filesOf(bytes).map((file) => (file.name === 'queries.jsonl' ? { name: file.name, bytes: Buffer.from('changed\n') } : file));
  const sums = checksumsText(entries.filter((file) => file.name !== 'SHA256SUMS' && file.name !== 'SHA256SUMS.sig'));
  return zipped(entries.map((file) => (file.name === 'SHA256SUMS' ? { name: file.name, bytes: Buffer.from(sums) } : file)));
};

describe('a pack downloaded through the real routes', () => {
  it('is the stored bytes, passes verify-pack, and its pack hash is the one in the answer, the record and the summary', async () => {
    const suite = await startSuite();
    const { created, bytes } = await suite.captured(view);
    const response = await suite.rig.app.inject({ url: downloadUrl(created.packId) });
    expect(response.statusCode).toBe(200);
    const downloaded = response.rawPayload;
    expect(Buffer.compare(downloaded, Buffer.from(bytes))).toBe(0);
    const verdict = await runVerifier(downloaded, suite.publicKeyPem);
    expect(verdict.exit).toBe(0);
    const recomputed = sha256(textOf(downloaded, 'SHA256SUMS'));
    const summary = evidencePackSummarySchema.parse((await suite.rig.app.inject({ url: `/v1/evidence-packs/${created.packId}` })).json());
    const record = await suite.store.readRecord(created.packId);
    expect([created.sha256, record?.sha256, summary.sha256]).toEqual([recomputed, recomputed, recomputed]);
    expect(verdict.stdout).toContain(recomputed);
    await suite.rig.stop();
  });
});

describe('a stored pack whose bytes changed', () => {
  const refusedWhenChanged = async (change: (bytes: Uint8Array) => Uint8Array): Promise<void> => {
    const bucket = createMemoryBucket();
    const suite = await startSuite({ store: createObjectStoreOver(bucket) });
    const { created } = await suite.captured(view);
    const zipKey = (await bucket.keys('')).find((key) => key.endsWith('.zip'));
    expect(zipKey).toBeDefined();
    bucket.overwrite(zipKey as string, change((await bucket.get(zipKey as string)) as Uint8Array));
    const response = await suite.rig.app.inject({ url: downloadUrl(created.packId) });
    expect(response.statusCode).toBeGreaterThanOrEqual(500);
    expect((response.json() as { error: { code: string } }).error.code).toBe('EVIDENCE_PACK_DAMAGED');
    expect(response.headers['content-type']).not.toContain('zip');
    expect(Buffer.byteLength(response.rawPayload)).toBeLessThan(2000);
    await vi.waitFor(() => expect(suite.rig.events.some((event) => event.action === 'evidence.pack.download' && event.result === 'refused')).toBe(true));
    expect(suite.rig.events.find((event) => event.action === 'evidence.pack.download' && event.result === 'refused')).toMatchObject({ detail: { evidencePackAccess: { cause: 'integrity' } } });
    await suite.rig.stop();
  };

  it('is refused as damaged, serves no byte and leaves an event of the refusal when it is changed by a byte', () => refusedWhenChanged(changedByte));
  it('is refused as damaged, serves no byte and leaves an event of the refusal when it is rebuilt so its own checks pass', () => refusedWhenChanged(rebuiltWithChange));
});

describe('a person who lost the grant on the source', () => {
  it('is refused, the refusal is audited, and no source is read', async () => {
    let denied = false;
    const { store, calls } = spyOver(createStubEvidencePackStore());
    const suite = await startSuite({ store, rig: { deny: () => denied } });
    const { created } = await suite.captured(view);
    denied = true;
    calls.length = 0;
    const sourceReads = suite.rig.executor.calls.length;
    const response = await suite.rig.app.inject({ url: downloadUrl(created.packId) });
    expect(response.statusCode).toBe(403);
    expect((response.json() as { error: { code: string } }).error.code).toBe('ACCESS_DENIED');
    expect(suite.rig.executor.calls.length).toBe(sourceReads);
    expect(calls).not.toContain('read');
    await vi.waitFor(() => expect(suite.rig.events.some((event) => event.action === 'evidence.pack.download' && event.result === 'refused')).toBe(true));
    expect(suite.rig.events.find((event) => event.action === 'evidence.pack.download' && event.result === 'refused')).toMatchObject({ sourceId: 'demo', detail: { evidencePackAccess: { cause: 'grant' } } });
    await suite.rig.stop();
  });
});
