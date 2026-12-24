import { edgeRefSegmentOf, parseEdgeRefSegment, type CapturedEdgeEvidence, type CapturedView } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { assemblePack, statedPolicyVersion, REDACTION_PROFILE, type PackAssemblyInput } from './assemble-pack.js';
import { PackBuildError } from './build-pack.js';
import { readPack } from './read-pack.js';
import { buildSigned, edge, input as packInput, node, testPublicKeyPem, testSigner } from './testing/pack-fixtures.js';
import { verifyPack } from './verify-pack.js';

const view = (over: Partial<CapturedView> = {}): CapturedView => ({
  reading: { nodes: [node('g-1'), node('g-2')], edges: [], notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 },
  maskedFields: 0,
  masked: false,
  window: { from: '2026-12-10T10:00:00.000Z', to: '2026-12-10T10:00:01.500Z' },
  database: 'graph-db',
  serverVersion: 'Neo4j/5.26.0',
  bookmarks: ['bm-1', 'bm-2'],
  policyVersion: '7',
  sourceIdentityHash: 'b'.repeat(64),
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
    expect(built.manifest.counts.evidenceRefs).toBe(0);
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

  it('writes one evidence line for each stored edge in the order of the elements, with the edge reference and the references the gate returned, and the counts agree with the files', async () => {
    const second = { ...edge, ref: { ...edge.ref, stableId: 'r-2' }, evidenceRefs: ['ev-3'] };
    const built = await assemblePack(input({ view: view({ reading: { ...view().reading, edges: [edge, second] } }) }), testSigner);
    const files = new Map(readPack(Buffer.concat(built.chunks)).files.map((file) => [file.name, Buffer.from(file.bytes).toString('utf8')]));
    const lines = (files.get('evidence.jsonl') ?? '').trim().split('\n').map((line) => JSON.parse(line) as unknown);
    expect(lines).toEqual([
      { edgeRef: edge.ref, evidenceRefs: ['ev-1', 'ev-2'] },
      { edgeRef: second.ref, evidenceRefs: ['ev-3'] },
    ]);
    expect(built.manifest.counts).toEqual({ nodes: 2, edges: 2, evidenceRefs: 3 });
    expect(verifyPack(Buffer.concat(built.chunks), testPublicKeyPem)).toEqual({ ok: true, report: expect.anything() });
  });

  it('writes a derived edge with its rule and supports exactly as captured, an aggregate edge with an empty list and the code no-stable-id, and no line for a support outside the capture', async () => {
    const end = (id: string) => ({ sourceId: 'alpha', entityType: 'gadget', stableId: id });
    const derivation = { ruleId: 'shared', ruleVersion: 3, supportingEdgeRefs: [edge.ref] };
    const derived = { ...edge, ref: { sourceId: 'alpha', derived: { ruleId: 'shared', from: end('a'), to: end('b') } }, semantics: 'derived' as const, evidenceRefs: [], derivation };
    const aggregate = { ...edge, ref: { sourceId: 'alpha', aggregate: { type: 'MADE_BY', from: end('a'), to: end('b') } }, evidenceRefs: [], memberCount: { value: 4, quality: 'exact' as const, scope: 'members' } };
    const built = await assemblePack(input({ view: view({ reading: { ...view().reading, edges: [edge, aggregate, derived] } }) }), testSigner);
    const files = new Map(readPack(Buffer.concat(built.chunks)).files.map((file) => [file.name, Buffer.from(file.bytes).toString('utf8')]));
    const lines = (files.get('evidence.jsonl') ?? '').trim().split('\n').map((line) => JSON.parse(line) as unknown);
    expect(lines).toEqual([
      { edgeRef: edge.ref, evidenceRefs: ['ev-1', 'ev-2'] },
      { edgeRef: aggregate.ref, evidenceRefs: [], unavailable: { code: 'no-stable-id' } },
      { edgeRef: derived.ref, evidenceRefs: [], derivation },
    ]);
    expect(built.manifest.counts).toEqual({ nodes: 2, edges: 3, evidenceRefs: 2 });
    expect(built.manifest.completeness.unavailableEvidenceRefs).toEqual([]);
    expect(verifyPack(Buffer.concat(built.chunks), testPublicKeyPem)).toEqual({ ok: true, report: expect.anything() });
  });

  describe('absent and unreadable evidence', () => {
    const stored = (id: string, refs: string[] = []) => ({ ...edge, ref: { ...edge.ref, stableId: id }, evidenceRefs: refs });
    const state = (e: { ref: typeof edge.ref }, readable: number, unreadableProperties: string[] = []): CapturedEdgeEvidence => ({ ref: e.ref, readable, unreadableProperties });
    const linesOf = async (edges: CapturedView['reading']['edges'], evidence: readonly CapturedEdgeEvidence[] | undefined) => {
      const built = await assemblePack(input({ view: view({ reading: { ...view().reading, edges }, ...(evidence === undefined ? {} : { evidence }) }) }), testSigner);
      const files = new Map(readPack(Buffer.concat(built.chunks)).files.map((file) => [file.name, Buffer.from(file.bytes).toString('utf8')]));
      return { built, lines: (files.get('evidence.jsonl') ?? '').trim().split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as Record<string, unknown>) };
    };

    it('writes a stored edge with no record as unavailable with the code of the evidence read and lists its reference, which decodes to the edge of exactly one line', async () => {
      const none = stored('r-none');
      const ok = stored('r-ok', ['ev-1']);
      const { built, lines } = await linesOf([none, ok], [state(none, 0), state(ok, 1)]);
      expect(lines[0]).toEqual({ edgeRef: none.ref, evidenceRefs: [], unavailable: { code: 'EVIDENCE_NOT_AVAILABLE' } });
      expect(lines[1]).toEqual({ edgeRef: ok.ref, evidenceRefs: ['ev-1'] });
      const listed = built.manifest.completeness.unavailableEvidenceRefs;
      expect(listed).toEqual([edgeRefSegmentOf(none.ref)]);
      expect(parseEdgeRefSegment(listed[0] ?? '')).toEqual(none.ref);
      expect(lines.filter((line) => 'unavailable' in line)).toHaveLength(1);
      expect(verifyPack(Buffer.concat(built.chunks), testPublicKeyPem)).toEqual({ ok: true, report: expect.anything() });
    });

    it('names the unreadable properties of an edge with only unreadable records and of one with both kinds, and lists neither', async () => {
      const only = stored('r-only');
      const mixed = stored('r-mixed', ['ev-1']);
      const { built, lines } = await linesOf([only, mixed], [state(only, 0, ['firstRecord']), state(mixed, 1, ['secondRecord'])]);
      expect(lines[0]).toEqual({ edgeRef: only.ref, evidenceRefs: [], unreadableProperties: ['firstRecord'] });
      expect(lines[1]).toEqual({ edgeRef: mixed.ref, evidenceRefs: ['ev-1'], unreadableProperties: ['secondRecord'] });
      expect(built.manifest.completeness.unavailableEvidenceRefs).toEqual([]);
    });

    it('gives an aggregate edge the code no-stable-id and does not list it, and gives a derived edge neither', async () => {
      const end = (id: string) => ({ sourceId: 'alpha', entityType: 'gadget', stableId: id });
      const aggregate = { ...edge, ref: { sourceId: 'alpha', aggregate: { type: 'MADE_BY', from: end('a'), to: end('b') } }, evidenceRefs: [], memberCount: { value: 4, quality: 'exact' as const, scope: 'members' } };
      const derived = { ...edge, ref: { sourceId: 'alpha', derived: { ruleId: 'shared', from: end('a'), to: end('b') } }, semantics: 'derived' as const, evidenceRefs: [], derivation: { ruleId: 'shared', ruleVersion: 1, supportingEdgeRefs: [edge.ref] } };
      const { built, lines } = await linesOf([aggregate, derived], []);
      expect(lines[0]).toEqual({ edgeRef: aggregate.ref, evidenceRefs: [], unavailable: { code: 'no-stable-id' } });
      expect(lines[1]).not.toHaveProperty('unavailable');
      expect(built.manifest.completeness.unavailableEvidenceRefs).toEqual([]);
    });

    it('makes no claim about an edge when the reader reported no evidence state', async () => {
      const { built, lines } = await linesOf([stored('r-none')], undefined);
      expect(lines[0]).toEqual({ edgeRef: stored('r-none').ref, evidenceRefs: [] });
      expect(built.manifest.completeness.unavailableEvidenceRefs).toEqual([]);
    });

    it('refuses to build when the reader reported states but none for a stored edge, so a pack never looks complete when it is not', async () => {
      const one = stored('r-one');
      const two = stored('r-two');
      await expect(linesOf([one, two], [state(one, 1)])).rejects.toBeInstanceOf(PackBuildError);
    });

    it('lists a reference over the endpoint\'s limit, which still decodes to its edge offline and is refused by the endpoint\'s own bound', async () => {
      const long = stored('x'.repeat(3000));
      const { built } = await linesOf([long], [state(long, 0)]);
      const [listed] = built.manifest.completeness.unavailableEvidenceRefs;
      expect(listed?.length).toBeGreaterThan(2048);
      expect(parseEdgeRefSegment(listed ?? '', 100_000)).toEqual(long.ref);
      expect(parseEdgeRefSegment(listed ?? '')).toBeUndefined();
    });

    it('still verifies a pack made before the record, and a legacy manifest with a non-empty list', async () => {
      const before = await buildSigned(packInput());
      expect(verifyPack(Buffer.concat(before.chunks), testPublicKeyPem)).toEqual({ ok: true, report: expect.anything() });
      const base = packInput();
      const legacy = await buildSigned({ ...base, manifest: { ...base.manifest, completeness: { partial: false, unavailableEvidenceRefs: ['anything'] } } });
      expect(verifyPack(Buffer.concat(legacy.chunks), testPublicKeyPem)).toEqual({ ok: true, report: expect.anything() });
    });
  });

  describe('the picture of the view', () => {
    const PICTURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3);

    it('says the picture is absent, lists no object for it and still verifies when the browser drew none', async () => {
      const built = await assemblePack(input(), testSigner);
      const files = readPack(Buffer.concat(built.chunks)).files.map((file) => file.name);
      expect(files).not.toContain('view.png');
      expect(built.manifest.absent).toEqual([{ path: 'view.png', reason: 'not-drawn' }]);
      expect(built.manifest.objects.map((object) => object.path)).not.toContain('view.png');
      expect(verifyPack(Buffer.concat(built.chunks), testPublicKeyPem)).toEqual({ ok: true, report: expect.objectContaining({ imagePresent: false }) });
    });

    it('writes the bytes as view.png, lists the object and the checksum, says nothing of absence and verifies', async () => {
      const built = await assemblePack(input({ viewImage: PICTURE }), testSigner);
      const pack = readPack(Buffer.concat(built.chunks));
      expect(Buffer.from(pack.files.find((file) => file.name === 'view.png')?.bytes ?? []).equals(Buffer.from(PICTURE))).toBe(true);
      expect(built.manifest).not.toHaveProperty('absent');
      expect(built.manifest.objects).toContainEqual({ path: 'view.png', mediaType: 'image/png' });
      expect(Buffer.from(pack.files.find((file) => file.name === 'SHA256SUMS')?.bytes ?? []).toString('utf8')).toContain('  view.png');
      expect(verifyPack(Buffer.concat(built.chunks), testPublicKeyPem)).toEqual({ ok: true, report: expect.objectContaining({ imagePresent: true }) });
    });

    it('cannot sign a pack that holds the picture and calls it absent, whatever the caller states', async () => {
      const base = packInput();
      const stated = { ...base.manifest, absent: [{ path: 'view.png', reason: 'not-drawn' }] } as unknown as typeof base.manifest;
      const built = await buildSigned({ ...base, viewImage: PICTURE, manifest: stated });
      expect(built.manifest).not.toHaveProperty('absent');
      expect(built.manifest.formatVersion).toBe(1);
    });
  });

  describe('a partial capture and the not-retrieved count', () => {
    it('names the lines of queries.jsonl whose read was partial, and has none when no read was', async () => {
      const reads = [firstRead, { ...firstRead, partial: true }, firstRead, { ...firstRead, partial: true }];
      const partial = await assemblePack(input({ view: view({ reads }) }), testSigner);
      expect(partial.manifest.completeness).toMatchObject({ partial: true, partialQueryLines: [2, 4] });
      const whole = await assemblePack(input(), testSigner);
      expect(whole.manifest.completeness.partial).toBe(false);
      expect(whole.manifest.completeness).not.toHaveProperty('partialQueryLines');
      expect(verifyPack(Buffer.concat(partial.chunks), testPublicKeyPem)).toEqual({ ok: true, report: expect.anything() });
    });

    it.each([
      ['exact', { value: 4, quality: 'exact' as const, scope: 'coverage' }],
      ['estimated', { value: 7, quality: 'estimated' as const, scope: 'coverage', observedAt: '2026-12-01T00:00:00Z' }],
      ['lowerBound', { value: 9, quality: 'lowerBound' as const, scope: 'coverage' }],
      ['unknown, with no value', { quality: 'unknown' as const, scope: 'coverage' }],
    ])('copies the not-retrieved count with its quality and scope as captured: %s', async (_name, count) => {
      const built = await assemblePack(input({ view: view({ reading: { ...view().reading, notRetrieved: count } }) }), testSigner);
      expect(built.manifest.completeness.notRetrieved).toEqual(count);
      expect(verifyPack(Buffer.concat(built.chunks), testPublicKeyPem)).toEqual({ ok: true, report: expect.anything() });
    });

    it('records the not-retrieved count of a whole capture and of a partial one alike', async () => {
      const whole = await assemblePack(input(), testSigner);
      const partial = await assemblePack(input({ view: view({ reads: [{ ...firstRead, partial: true }] }) }), testSigner);
      expect(whole.manifest.completeness.notRetrieved).toEqual({ value: 0, quality: 'exact', scope: 'coverage' });
      expect(partial.manifest.completeness.notRetrieved).toEqual(whole.manifest.completeness.notRetrieved);
    });
  });

  it('keeps a repeated evidence text as the captured edge holds it, and counts both', async () => {
    const repeated = { ...edge, evidenceRefs: ['ev-1', 'ev-1'] };
    const built = await assemblePack(input({ view: view({ reading: { ...view().reading, edges: [repeated] } }) }), testSigner);
    const files = new Map(readPack(Buffer.concat(built.chunks)).files.map((file) => [file.name, Buffer.from(file.bytes).toString('utf8')]));
    expect(JSON.parse((files.get('evidence.jsonl') ?? '').trim()) as unknown).toEqual({ edgeRef: edge.ref, evidenceRefs: ['ev-1', 'ev-1'] });
    expect(built.manifest.counts.evidenceRefs).toBe(2);
  });

  it('writes an edge with no evidence reference as a line with an empty list, and fails verification when a line is changed by one byte', async () => {
    const bare = { ...edge, evidenceRefs: [] };
    const built = await assemblePack(input({ view: view({ reading: { ...view().reading, edges: [bare] } }) }), testSigner);
    expect(built.manifest.counts.evidenceRefs).toBe(0);
    const bytes = Buffer.concat(built.chunks);
    const at = bytes.indexOf(Buffer.from('"evidenceRefs":[]'));
    expect(at).toBeGreaterThan(0);
    const changed = Buffer.from(bytes);
    changed[at + 2] = changed[at + 2] === 0x45 ? 0x46 : 0x45;
    expect(verifyPack(changed, testPublicKeyPem)).toMatchObject({ ok: false });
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

  it('states none as 0 and a whole number as itself, and builds nothing on a version no decision gives or a template version that is not a number', async () => {
    expect(statedPolicyVersion('none')).toBe(0);
    expect(statedPolicyVersion('12')).toBe(12);
    for (const malformed of ['1.5', '', 'investigator.g4', 'investigator.g04.s0.m1']) {
      await expect(assemblePack(input({ policyVersion: malformed }), testSigner)).rejects.toBeInstanceOf(PackBuildError);
    }
    expect((await assemblePack(input({ policyVersion: 'none' }), testSigner)).manifest.policy.version).toBe(0);
    await expect(assemblePack(input({ view: view({ reads: [{ ...firstRead, templateVersion: 'v1' }] }) }), testSigner)).rejects.toBeInstanceOf(PackBuildError);
  });

  it('states the version of a signed-in person\'s decision on the source in a manifest of format 2 that verifies', async () => {
    const built = await assemblePack(input({ policyVersion: 'investigator.g4.s0.m1' }), testSigner);
    expect(built.manifest).toMatchObject({ formatVersion: 2, policy: { version: 'investigator.g4.s0.m1' } });
    expect(verifyPack(Buffer.concat(built.chunks), testPublicKeyPem)).toMatchObject({ ok: true });
  });

  it('states none as 0 in a manifest of format 1', async () => {
    const built = await assemblePack(input({ policyVersion: 'none' }), testSigner);
    expect(built.manifest).toMatchObject({ formatVersion: 1, policy: { version: 0 } });
    expect(verifyPack(Buffer.concat(built.chunks), testPublicKeyPem)).toMatchObject({ ok: true });
  });

  it('never carries the principal id or key text: the reference is what it was given', async () => {
    const built = await assemblePack(input(), testSigner);
    expect(Buffer.concat(built.chunks).toString('latin1')).not.toContain('PRIVATE KEY');
  });
});
