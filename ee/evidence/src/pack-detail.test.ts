import { EvidencePackError, evidencePackDetailSchema, packManifestSchema, PACK_FILE_NAMES } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { packDetailOf, packHeldOf } from './pack-detail.js';
import { readZip } from './zip.js';
import { buildSigned, edge, entriesOfBuilt, input, joinChunks, node, query, withEntry, zipEntries } from './testing/pack-fixtures.js';

const manifestOf = (bytes: Uint8Array) => {
  
  const raw = readZip(bytes).find((entry) => entry.name === PACK_FILE_NAMES.manifest)?.bytes ?? new Uint8Array();
  return packManifestSchema.parse(JSON.parse(Buffer.from(raw).toString('utf8')));
};

async function detailOf(over: Parameters<typeof input>[0] = {}) {
  const built = await buildSigned(input(over));
  const bytes = joinChunks(built.chunks);
  return { bytes, built, detail: packDetailOf(bytes, manifestOf(bytes)) };
}

const aggregateEdge = { ...edge, ref: { sourceId: 'alpha', aggregate: { type: 'MADE_BY', from: { sourceId: 'alpha', entityType: 'gadget', stableId: 'a' }, to: { sourceId: 'alpha', entityType: 'gadget', stableId: 'b' } } }, memberCount: { value: 4, quality: 'exact' as const, scope: 'aggregate-members' }, evidenceRefs: [] };

describe('whether a stored pack states a figure of what it does not list', () => {
  const uncounted = { ...aggregateEdge, memberCount: { quality: 'unknown' as const, scope: 'aggregate-members' } };
  const over: Parameters<typeof input>[0] = { elements: [{ kind: 'edge', element: uncounted }], evidence: [{ edgeRef: uncounted.ref, evidenceRefs: [] }] };
  const states = async (value: Parameters<typeof input>[0]) => {
    const { bytes } = await detailOf(value);
    return packHeldOf(bytes, manifestOf(bytes)).statesUnlistedCount;
  };

  it('counts the picture of a view with an aggregate, which draws its member count', async () => {
    expect(await states({ ...over, viewImage: Buffer.from('a picture') })).toBe(true);
    expect(await states(over)).toBe(false);
    expect(await states({ viewImage: Buffer.from('a picture') })).toBe(false);
  });
});

describe('the detail of a stored pack', () => {
  it('counts what the pack holds, with its server version and nothing of the database name or the bookmarks', async () => {
    const { detail } = await detailOf();
    expect(detail.captured).toMatchObject({ entities: 2, relationships: 1, aggregateRelationships: 0, evidenceRecords: 2, maskedFields: 0, queries: { value: 1, quality: 'exact' } });
    expect(detail.serverVersion).toBe('5.26.0');
    expect(JSON.stringify(detail)).not.toMatch(/neo4j|bm-1/);
    expect(evidencePackDetailSchema.safeParse({ ...detail, database: 'neo4j' }).success).toBe(false);
    expect(evidencePackDetailSchema.safeParse({ ...detail, bookmarks: ['bm-1'] }).success).toBe(false);
  });

  it('counts masked fields, names the properties whose evidence values are not shown, and counts an aggregate apart without listing it as absent', async () => {
    const masked = { ...node('g-3'), properties: [{ key: 'name', value: 'J•••', dataClass: 'name' as const, masked: true, maskedBy: 'policy' as const }, { key: 'title', value: 'x', dataClass: 'text' as const, masked: false }] };
    const { detail } = await detailOf({
      elements: [{ kind: 'node', element: masked }, { kind: 'edge', element: edge }, { kind: 'edge', element: aggregateEdge }],
      evidence: [{ edgeRef: edge.ref, evidenceRefs: ['ev-1', 'ev-2'], unreadableProperties: ['note', 'weight'] }, { edgeRef: aggregateEdge.ref, evidenceRefs: [], unavailable: { code: 'no-stable-id' as const } }],
    });
    expect(detail.captured).toMatchObject({ entities: 1, relationships: 1, aggregateRelationships: 1, maskedFields: 1 });
    expect(detail.evidenceValuesNotShown).toEqual(['note', 'weight']);
    expect(detail.absent.map((item) => item.kind)).not.toContain('evidence-unavailable');
  });

  it('lists each absent item the pack records, with its count and quality, and nothing for a complete pack with its picture', async () => {
    const complete = await detailOf();
    expect(complete.detail.absent.map((item) => item.kind)).toEqual(['view-image']);
    const partial = await detailOf({ manifest: { ...input().manifest, completeness: { partial: true, unavailableEvidenceRefs: ['ev-9', 'ev-8'], partialQueryLines: [1], notRetrieved: { value: 38, quality: 'estimated', scope: 'elements' } } }, queries: [{ ...query, partial: true }] });
    expect(partial.detail.absent).toEqual([
      { kind: 'not-retrieved', count: { value: 38, quality: 'estimated', scope: 'elements' } },
      { kind: 'partial-read', count: { value: 1, quality: 'exact', scope: 'pack-queries' } },
      { kind: 'evidence-unavailable', count: { value: 2, quality: 'exact', scope: 'pack-evidence' } },
      { kind: 'view-image', count: { value: 1, quality: 'exact', scope: 'pack-files' } },
    ]);
    expect(partial.detail.captured.viewImage).toBe('absent');
  });

  it('lists nothing as not retrieved when the capture recorded an exact zero, and lists a lower bound of zero', async () => {
    const zero = await detailOf({ manifest: { ...input().manifest, completeness: { partial: false, unavailableEvidenceRefs: [], notRetrieved: { value: 0, quality: 'exact', scope: 'elements' } } } });
    expect(zero.detail.absent.map((item) => item.kind)).toEqual(['view-image']);
    const bound = await detailOf({ manifest: { ...input().manifest, completeness: { partial: true, unavailableEvidenceRefs: [], notRetrieved: { value: 0, quality: 'lowerBound', scope: 'elements' } } } });
    expect(bound.detail.absent.map((item) => item.kind)).toContain('not-retrieved');
  });

  it('refuses a line it does not recognise, and echoes nothing of it', async () => {
    const { built, bytes } = await detailOf();
    const secret = 'SECRET-VALUE';
    const broken = zipEntries(withEntry(entriesOfBuilt(built), PACK_FILE_NAMES.queries, `{"surprise":"${secret}"}\n`));
    expect(() => packDetailOf(broken, manifestOf(bytes))).toThrow(EvidencePackError);
    try {
      packDetailOf(broken, manifestOf(bytes));
    } catch (error) {
      expect(String(error) + JSON.stringify(error)).not.toContain(secret);
    }
  });
});
