import { describe, expect, it } from 'vitest';
import { auditDetailSchema, EVIDENCE_PACK_REFUSAL_CAUSES, parseAuditDetail } from './audit.js';
import { evidencePackFileSchema, evidencePackFilename, evidencePackReadParamsSchema, evidencePackReadQuerySchema, evidencePackSummarySchema, summaryManifestOf } from './evidence-pack-read.js';
import { parseExtensionRefusal } from './extension.js';
import type { PackManifest } from './evidence-pack.js';

const manifest: PackManifest = {
  notice: 'Not a legal archive. Immutability does not make a pack legal evidence. Chain of custody and retention follow customer policy.',
  formatVersion: 1,
  signingKeyId: 'a'.repeat(64),
  packId: 'pack-1',
  investigationId: 'inv-1',
  sourceId: 'alpha',
  capturedAtUtc: '2026-12-09T10:00:00Z',
  captureWindow: { from: '2026-12-09T10:00:00Z', to: '2026-12-09T10:00:05Z' },
  sourceReadContext: { database: 'neo4j', serverVersion: '5.26.0', bookmarks: ['bm-1'] },
  policy: { version: 7, principalRef: 'ref', redactionProfile: 'investigator' },
  counts: { nodes: 2, edges: 1, evidenceRefs: 2 },
  completeness: { partial: true, unavailableEvidenceRefs: ['ev-9'], partialQueryLines: [2] },
  objects: [{ path: 'manifest.json', mediaType: 'application/json' }],
  retention: { class: 'customer-default', legalHold: false },
  generator: { neburyxVersion: '0.2.0' },
};
const detail = {
  captured: { entities: 2, relationships: 1, aggregateRelationships: 0, evidenceRecords: 2, queries: { value: 1, quality: 'exact' as const, scope: 'pack-queries' }, maskedFields: 0, viewImage: 'included' as const },
  evidenceValuesNotShown: [],
  serverVersion: '5.26.0',
  absent: [],
};
const summary = { status: 'stored' as const, packId: 'pack-1', investigationId: 'inv-1', sourceId: 'alpha', createdAtUtc: '2026-12-09T10:00:00.000Z', sizeBytes: 1200, sha256: 'b'.repeat(64), detail, manifest: summaryManifestOf(manifest) };

describe('the summary of a stored pack', () => {
  it('holds exactly the declared members of the manifest, and none that names a person, a policy version or the read', () => {
    const projected = summaryManifestOf(manifest);
    expect(Object.keys(projected).sort()).toEqual(['captureWindow', 'completeness', 'counts', 'capturedAtUtc', 'formatVersion', 'policy', 'retention', 'signingKeyId'].sort());
    expect(projected.policy).toEqual({ redactionProfile: 'investigator' });
    const text = JSON.stringify(summary);
    for (const hidden of ['principalRef', 'bookmarks', 'sourceReadContext', 'objects', '"version"', 'createdBy', 'neo4j']) expect(text).not.toContain(hidden);
    expect(evidencePackSummarySchema.safeParse(summary).success).toBe(true);
  });

  it('carries the partial query lines and the count of what was not retrieved only when the manifest has them', () => {
    expect(summaryManifestOf(manifest).completeness).toEqual({ partial: true, unavailableEvidenceRefs: ['ev-9'], partialQueryLines: [2] });
    const bare = summaryManifestOf({ ...manifest, completeness: { partial: false, unavailableEvidenceRefs: [] } });
    expect(bare.completeness).toEqual({ partial: false, unavailableEvidenceRefs: [] });
    const counted = summaryManifestOf({ ...manifest, completeness: { partial: true, unavailableEvidenceRefs: [], notRetrieved: { value: 3, quality: 'lowerBound', scope: 'coverage' } } });
    expect(counted.completeness.notRetrieved).toEqual({ value: 3, quality: 'lowerBound', scope: 'coverage' });
  });

  it('is strict: a member it does not name, another status and a bad hash are refused', () => {
    for (const bad of [{ ...summary, createdBy: 'person-1' }, { ...summary, status: 'ready' }, { ...summary, sha256: 'B'.repeat(64) }, { ...summary, manifest: { ...summary.manifest, objects: [] } }]) {
      expect(evidencePackSummarySchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('the path of the pack routes', () => {
  it('takes a safe pack id alone, never the reserved status, and no query but mask', () => {
    expect(evidencePackReadParamsSchema.safeParse({ id: 'pack-1' }).success).toBe(true);
    for (const bad of [{ id: 'status' }, { id: '../x' }, { id: '' }, { id: 'a', extra: 1 }]) expect(evidencePackReadParamsSchema.safeParse(bad).success).toBe(false);
    expect(evidencePackReadQuerySchema.safeParse({}).success).toBe(true);
    expect(evidencePackReadQuerySchema.safeParse({ x: '1' }).success).toBe(false);
  });
});

describe('the file answer', () => {
  it('is bytes, a name built from the pack id and the zip media type, and nothing else', () => {
    const file = { bytes: new Uint8Array([1]), filename: evidencePackFilename('pack-1'), mediaType: 'application/zip' };
    expect(evidencePackFileSchema.safeParse(file).success).toBe(true);
    for (const bad of [{ ...file, filename: 'x.zip' }, { ...file, filename: 'evidence-pack-../x.zip' }, { ...file, mediaType: 'text/html' }, { ...file, bytes: 'text' }, { ...file, extra: 1 }]) expect(evidencePackFileSchema.safeParse(bad).success).toBe(false);
  });
});

describe('the audit detail of a read or a download', () => {
  const parses = (detail: unknown): boolean => auditDetailSchema.safeParse(detail).success;
  it('holds the pack, its hash and size for a success and only the cause for a refusal, and nothing else', () => {
    expect(parses({ evidencePackAccess: { packId: 'pack-1', sha256: 'c'.repeat(64), sizeBytes: 5 } })).toBe(true);
    for (const cause of EVIDENCE_PACK_REFUSAL_CAUSES) expect(parses({ evidencePackAccess: { cause } })).toBe(true);
    for (const bad of [{ cause: 'because' }, { cause: 'grant', packId: 'pack-1' }, { packId: 'pack-1' }, { packId: 'pack-1', sha256: 'c'.repeat(64), sizeBytes: 5, cause: 'grant' }, {}]) {
      expect(parses({ evidencePackAccess: bad })).toBe(false);
    }
    expect(parseAuditDetail({ evidencePackAccess: { cause: 'grant' } })).toEqual({ evidencePackAccess: { cause: 'grant' } });
  });
});

describe('the refusals of a pack in the typed refusal union', () => {
  const refusal = (fields: Record<string, unknown>) => parseExtensionRefusal({ name: 'ExtensionRefusal', ...fields });
  it('accepts the two pack reasons of ACCESS_DENIED and the damaged code with nothing more, and refuses an audited flag or a detail', () => {
    for (const reason of ['pack-access-changed', 'pack-source-changed']) expect(refusal({ code: 'ACCESS_DENIED', reason })).toBeDefined();
    expect(refusal({ code: 'EVIDENCE_PACK_DAMAGED' })).toBeDefined();
    expect(refusal({ code: 'ACCESS_DENIED', reason: 'pack-access-changed', audited: true })).toBeUndefined();
    expect(refusal({ code: 'EVIDENCE_PACK_DAMAGED', reason: 'integrity' })).toBeUndefined();
    expect(refusal({ code: 'ACCESS_DENIED', reason: 'made-up' })).toBeUndefined();
  });
});
