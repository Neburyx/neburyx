import { evidencePackCaptureRequestSchema } from './evidence-capture.js';
import { describe, expect, it } from 'vitest';
import { PACK_FILE_NAMES, PACK_FORMAT_VERSIONS, PACK_NOTICE, packElementLineSchema, packEvidenceLineSchema, packManifestSchema, packQueryLineSchema } from './evidence-pack.js';

const end = (stableId: string) => ({ sourceId: 'alpha', entityType: 'gadget', stableId });
const node = {
  ref: end('g-1'),
  display: { title: 'Gadget g-1', type: 'gadget' },
  properties: [{ key: 'title', value: 'x', dataClass: 'text', masked: false }],
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
};
const storedRef = { sourceId: 'alpha', type: 'MADE_BY', from: 'gadget', to: 'gadget', stableId: 'r-1' };
const edge = { ref: storedRef, from: end('a'), to: end('b'), type: 'MADE_BY', direction: 'from-to', semantics: 'stored', properties: [], evidenceRefs: [], qualityFlags: [] };

const manifest = {
  notice: PACK_NOTICE,
  formatVersion: 1,
  signingKeyId: 'b'.repeat(64),
  packId: 'pack-1',
  investigationId: 'inv-1',
  sourceId: 'alpha',
  capturedAtUtc: '2026-12-09T10:00:00Z',
  captureWindow: { from: '2026-12-09T10:00:00Z', to: '2026-12-09T10:00:05Z' },
  sourceReadContext: { database: 'neo4j', serverVersion: '5.26.0', bookmarks: ['bm-1'] },
  policy: { version: 7, principalRef: 'principal-1', redactionProfile: 'investigator' },
  counts: { nodes: 42, edges: 57, evidenceRefs: 31 },
  completeness: { partial: false, unavailableEvidenceRefs: [] },
  objects: [{ path: 'elements.jsonl', mediaType: 'application/x-ndjson' }],
  retention: { class: 'customer-default', legalHold: false },
  generator: { neburyxVersion: '0.2.0' },
};

describe('the pack manifest', () => {
  it('accepts every field of the manifest', () => {
    expect(packManifestSchema.safeParse(manifest).success).toBe(true);
  });

  const stating = (formatVersion: number, version: unknown) => ({ ...manifest, formatVersion, policy: { ...manifest.policy, version } });

  it.each(['investigator.g2.s0.m1', 'administrator.g0.s1.m0', 'viewer.g12.s0.m0', 'viewer.g12.s0.m1.r0123456789abcdef', 'viewer.g12.s0.m1.pfedcba9876543210', 'viewer.g12.s0.m1.r0123456789abcdef.pfedcba9876543210'])('accepts format 2 with the version of a decision on a source, %s', (version) => {
    expect(packManifestSchema.safeParse(stating(2, version)).success).toBe(true);
  });

  it.each([
    ['format 2 with none', stating(2, 'none')],
    ['format 2 with the version of a person', stating(2, 'investigator.g2')],
    ['format 2 with a malformed text', stating(2, 'investigator.g02.s0.m0')],
    ['format 2 with a rule part that is not 16 hex digits', stating(2, 'investigator.g2.s0.m0.r0123')],
    ['format 1 with the version of a decision under a rule', stating(1, 'investigator.g2.s0.m1.r0123456789abcdef')],
    ['format 2 with a marks part that is not 16 hex digits', stating(2, 'investigator.g2.s0.m0.p0123')],
    ['format 2 with the marks part before the rule part', stating(2, 'investigator.g2.s0.m0.pfedcba9876543210.r0123456789abcdef')],
    ['format 2 with a number', stating(2, 7)],
    ['format 1 with a text', stating(1, 'investigator.g2.s0.m1')],
    ['a format it does not know', stating(3, 'investigator.g2.s0.m1')],
  ])('refuses %s', (_name, value) => {
    expect(packManifestSchema.safeParse(value).success).toBe(false);
  });

  it.each([
    ['the lines of the partial queries', { ...manifest, completeness: { partial: true, unavailableEvidenceRefs: [], partialQueryLines: [1, 3] } }],
    ['the not-retrieved count, exact', { ...manifest, completeness: { ...manifest.completeness, notRetrieved: { value: 4, quality: 'exact', scope: 'coverage' } } }],
    ['the not-retrieved count, unknown with no value', { ...manifest, completeness: { ...manifest.completeness, notRetrieved: { quality: 'unknown', scope: 'coverage' } } }],
  ])('accepts %s', (_name, value) => {
    expect(packManifestSchema.safeParse(value).success).toBe(true);
  });

  it.each([
    ['the absent picture', { ...manifest, absent: [{ path: 'view.png', reason: 'not-drawn' }] }],
  ])('accepts %s', (_name, value) => {
    expect(packManifestSchema.safeParse(value).success).toBe(true);
  });

  it.each([
    ['an empty list of what is absent', { ...manifest, absent: [] }],
    ['the same entry twice', { ...manifest, absent: [{ path: 'view.png', reason: 'not-drawn' }, { path: 'view.png', reason: 'not-drawn' }] }],
    ['another path absent', { ...manifest, absent: [{ path: 'elements.jsonl', reason: 'not-drawn' }] }],
    ['another reason', { ...manifest, absent: [{ path: 'view.png', reason: 'lost' }] }],
    ['an unknown key on an absent entry', { ...manifest, absent: [{ path: 'view.png', reason: 'not-drawn', extra: 1 }] }],
  ])('refuses %s', (_name, value) => {
    expect(packManifestSchema.safeParse(value).success).toBe(false);
  });

  it.each([
    ['no line named for the partial queries', { ...manifest, completeness: { ...manifest.completeness, partialQueryLines: [] } }],
    ['a line number of zero', { ...manifest, completeness: { ...manifest.completeness, partialQueryLines: [0] } }],
    ['a count with a quality that is not one of the four', { ...manifest, completeness: { ...manifest.completeness, notRetrieved: { value: 4, quality: 'about', scope: 'coverage' } } }],
    ['an unknown count that has a value', { ...manifest, completeness: { ...manifest.completeness, notRetrieved: { value: 4, quality: 'unknown', scope: 'coverage' } } }],
    ['an unknown field of the completeness', { ...manifest, completeness: { ...manifest.completeness, extra: 1 } }],
    ['an unknown field', { ...manifest, extra: 1 }],
    ['an encryption key reference on an object', { ...manifest, objects: [{ path: 'elements.jsonl', mediaType: 'application/x-ndjson', encryptionKeyRef: 'kms://k' }] }],
    ['a missing field', { ...manifest, retention: undefined }],
    ['a negative count', { ...manifest, counts: { ...manifest.counts, nodes: -1 } }],
    ['a fractional count', { ...manifest, counts: { ...manifest.counts, edges: 1.5 } }],
    ['no format version', { ...manifest, formatVersion: undefined }],
    ['another format version', { ...manifest, formatVersion: 2 }],
    ['no signing key id', { ...manifest, signingKeyId: undefined }],
    ['a short signing key id', { ...manifest, signingKeyId: 'b'.repeat(63) }],
    ['another notice', { ...manifest, notice: 'A legal archive.' }],
    ['no notice', { ...manifest, notice: undefined }],
  ])('refuses %s', (_name, value) => {
    expect(packManifestSchema.safeParse(value).success).toBe(false);
  });
});

describe('the lines of elements.jsonl', () => {
  it.each([['a node', { kind: 'node', element: node }], ['an edge', { kind: 'edge', element: edge }]])('accepts %s', (_name, line) => {
    expect(packElementLineSchema.safeParse(line).success).toBe(true);
  });

  it.each([
    ['another kind', { kind: 'aggregate', element: edge }],
    ['an edge under the node kind', { kind: 'node', element: edge }],
    ['a node with an unknown field', { kind: 'node', element: { ...node, extra: 1 } }],
    ['no element', { kind: 'node' }],
  ])('refuses %s', (_name, line) => {
    expect(packElementLineSchema.safeParse(line).success).toBe(false);
  });
});

describe('the lines of evidence.jsonl', () => {
  const derivation = { ruleId: 'shared', ruleVersion: 1, supportingEdgeRefs: [storedRef] };

  it.each([
    ['a stored edge', { edgeRef: storedRef, evidenceRefs: ['ev-1'] }],
    ['an aggregate edge that lists no evidence, with its code', { edgeRef: { sourceId: 'alpha', aggregate: { type: 'MADE_BY', from: end('a'), to: end('b') } }, evidenceRefs: [], unavailable: { code: 'no-stable-id' } }],
    ['a stored edge with no record, with its code', { edgeRef: storedRef, evidenceRefs: [], unavailable: { code: 'EVIDENCE_NOT_AVAILABLE' } }],
    ['a stored edge with unreadable evidence values', { edgeRef: storedRef, evidenceRefs: ['ev-1'], unreadableProperties: ['firstRecord'] }],
    ['a derived edge with its support', { edgeRef: { sourceId: 'alpha', derived: { ruleId: 'shared', from: end('a'), to: end('b') } }, evidenceRefs: [], derivation }],
  ])('accepts %s', (_name, line) => {
    expect(packEvidenceLineSchema.safeParse(line).success).toBe(true);
  });

  it.each([
    ['no edge reference', { evidenceRefs: [] }],
    ['evidence references that are not strings', { edgeRef: storedRef, evidenceRefs: [1] }],
    ['an unknown field', { edgeRef: storedRef, evidenceRefs: [], extra: 1 }],
    ['no unreadable property named', { edgeRef: storedRef, evidenceRefs: [], unreadableProperties: [] }],
    ['a code that is not one the evidence read reports', { edgeRef: storedRef, evidenceRefs: [], unavailable: { code: 'gone' } }],
    ['an unavailable object with an unknown field', { edgeRef: storedRef, evidenceRefs: [], unavailable: { code: 'no-stable-id', why: 'x' } }],
  ])('refuses %s', (_name, line) => {
    expect(packEvidenceLineSchema.safeParse(line).success).toBe(false);
  });
});

describe('the lines of queries.jsonl', () => {
  const line = { templateId: 'neighbors', templateVersion: 2, templateSha256: 'a'.repeat(64), params: { id: 'g-1' }, completedAt: '2026-12-09T10:00:01Z', partial: false };

  it('accepts a line with every member', () => {
    expect(packQueryLineSchema.safeParse(line).success).toBe(true);
  });

  it.each(Object.keys(line))('refuses a line without %s', (key) => {
    expect(packQueryLineSchema.safeParse({ ...line, [key]: undefined }).success).toBe(false);
  });

  it.each([['a short hash', 'a'.repeat(63)], ['an upper-case hash', 'A'.repeat(64)]])('refuses %s', (_name, templateSha256) => {
    expect(packQueryLineSchema.safeParse({ ...line, templateSha256 }).success).toBe(false);
  });
});

describe('the constants of the pack', () => {
  it('names the files of the layout once', () => {
    expect(Object.values(PACK_FILE_NAMES)).toEqual(['manifest.json', 'elements.jsonl', 'evidence.jsonl', 'queries.jsonl', 'view.png', 'SHA256SUMS', 'SHA256SUMS.sig']);
    expect(PACK_FORMAT_VERSIONS).toEqual([1, 2]);
  });
});

describe('the capture request', () => {
  const base = { entities: [], edges: [], aggregates: [], derived: [] };

  it.each([
    ['no picture', base],
    ['a picture as base64 text', { ...base, viewImage: 'iVBORw0KGgo=' }],
    ['a picture at the longest text', { ...base, viewImage: 'A'.repeat(11_184_812) }],
    ['text the server will judge as base64, which the schema does not', { ...base, viewImage: 'not base64!' }],
  ])('accepts %s', (_name, value) => {
    expect(evidencePackCaptureRequestSchema.safeParse(value).success).toBe(true);
  });

  it.each([
    ['a picture over the longest text', { ...base, viewImage: 'A'.repeat(11_184_813) }],
    ['a picture that is not text', { ...base, viewImage: [1, 2, 3] }],
    ['an unknown field', { ...base, picture: 'AAAA' }],
  ])('refuses %s', (_name, value) => {
    expect(evidencePackCaptureRequestSchema.safeParse(value).success).toBe(false);
  });
});
