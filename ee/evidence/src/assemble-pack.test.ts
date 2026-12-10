import type { CapturedView } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { assemblePack, policyVersionNumber, REDACTION_PROFILE, type PackAssemblyInput } from './assemble-pack.js';
import { PackBuildError } from './build-pack.js';
import { readPack } from './read-pack.js';
import { node, testPublicKeyPem, testSigner } from './testing/pack-fixtures.js';
import { verifyPack } from './verify-pack.js';

const view = (over: Partial<CapturedView> = {}): CapturedView => ({
  reading: { nodes: [node('g-1'), node('g-2')], edges: [], notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 },
  maskedFields: 0,
  window: { from: '2026-12-10T10:00:00.000Z', to: '2026-12-10T10:00:01.500Z' },
  database: 'graph-db',
  serverVersion: 'Neo4j/5.26.0',
  bookmarks: ['bm-1', 'bm-2'],
  reads: [{ templateId: 'entity-load-many', templateVersion: '1', templateSha256: 'a'.repeat(64), params: { refs: [{ entityType: 'gadget', stableId: 'g-1' }] }, completedAt: '2026-12-10T10:00:01.000Z', partial: false }],
  ...over,
});
const firstRead = view().reads[0];
if (firstRead === undefined) throw new Error('the fixture has no read');
const input = (over: Partial<PackAssemblyInput> = {}): PackAssemblyInput => ({ packId: 'pack-1', investigationId: 'inv-1', sourceId: 'alpha', capturedAtUtc: '2026-12-10T10:00:02.000Z', view: view(), policyVersion: '7', principalRef: 'f'.repeat(64), masked: false, generatorVersion: '0.2.0', ...over });

describe('assembling the pack of a capture', () => {
  it('writes the elements, one query line for each read, and a manifest of where and how the capture was made, and the pack verifies', async () => {
    const built = await assemblePack(input(), testSigner);
    const files = new Map(readPack(Buffer.concat(built.chunks)).files.map((file) => [file.name, Buffer.from(file.bytes).toString('utf8')]));
    expect(files.get('elements.jsonl')?.trim().split('\n')).toHaveLength(2);
    expect(files.get('queries.jsonl')?.trim().split('\n')).toHaveLength(1);
    expect(files.get('evidence.jsonl')).toBe('');
    expect(built.manifest).toMatchObject({
      packId: 'pack-1',
      investigationId: 'inv-1',
      sourceId: 'alpha',
      capturedAtUtc: '2026-12-10T10:00:02.000Z',
      captureWindow: { from: '2026-12-10T10:00:00.000Z', to: '2026-12-10T10:00:01.500Z' },
      sourceReadContext: { database: 'graph-db', serverVersion: 'Neo4j/5.26.0', bookmarks: ['bm-1', 'bm-2'] },
      policy: { version: 7, principalRef: 'f'.repeat(64), redactionProfile: REDACTION_PROFILE.plain },
      completeness: { partial: false, unavailableEvidenceRefs: [] },
      retention: { class: 'customer-default', legalHold: false },
      generator: { neburyxVersion: '0.2.0' },
      counts: { nodes: 2, edges: 0, evidenceRefs: 0 },
    });
    expect(verifyPack(Buffer.concat(built.chunks), testPublicKeyPem)).toEqual({ ok: true, report: expect.anything() });
  });

  it('records a masked capture as such, and a partial read as a partial capture', async () => {
    const built = await assemblePack(input({ masked: true, view: view({ reads: [{ ...firstRead, partial: true }] }) }), testSigner);
    expect(built.manifest.policy.redactionProfile).toBe(REDACTION_PROFILE.masked);
    expect(built.manifest.completeness.partial).toBe(true);
  });

  it('writes an unknown version and no bookmark when the reads gave none', async () => {
    const built = await assemblePack(input({ view: view({ serverVersion: 'unknown', bookmarks: [] }) }), testSigner);
    expect(built.manifest.sourceReadContext).toEqual({ database: 'graph-db', serverVersion: 'unknown', bookmarks: [] });
  });

  it('maps a policy version that is not a whole number to 0, and fails on a template version that is not one, building nothing', async () => {
    expect(policyVersionNumber('none')).toBe(0);
    expect(policyVersionNumber('12')).toBe(12);
    expect(policyVersionNumber('1.5')).toBe(0);
    expect((await assemblePack(input({ policyVersion: 'none' }), testSigner)).manifest.policy.version).toBe(0);
    await expect(assemblePack(input({ view: view({ reads: [{ ...firstRead, templateVersion: 'v1' }] }) }), testSigner)).rejects.toBeInstanceOf(PackBuildError);
  });

  it('never carries the principal id or key text: the reference is what it was given', async () => {
    const built = await assemblePack(input(), testSigner);
    expect(Buffer.concat(built.chunks).toString('latin1')).not.toContain('PRIVATE KEY');
  });
});
