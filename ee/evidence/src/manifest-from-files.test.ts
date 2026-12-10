import { describe, expect, it } from 'vitest';
import { buildSigned, input } from './testing/pack-fixtures.js';

describe('the manifest of a pack', () => {
  it('counts the lines and the evidence references of the files', async () => {
    const { manifest } = await buildSigned(input());
    expect(manifest.counts).toEqual({ nodes: 2, edges: 1, evidenceRefs: 2 });
  });

  it('replaces a caller count that differs from the files', async () => {
    const base = input();
    const { manifest } = await buildSigned({ ...base, manifest: { ...base.manifest, counts: { nodes: 99, edges: 99, evidenceRefs: 99 } } });
    expect(manifest.counts).toEqual({ nodes: 2, edges: 1, evidenceRefs: 2 });
  });

  it('lists every file but the manifest and the sums, and view.png exactly when given', async () => {
    const paths = async (viewImage?: Uint8Array) => (await buildSigned(input(viewImage === undefined ? {} : { viewImage }))).manifest.objects.map((object) => object.path);
    expect(await paths()).toEqual(['elements.jsonl', 'evidence.jsonl', 'queries.jsonl']);
    expect(await paths(Buffer.from([1]))).toEqual(['elements.jsonl', 'evidence.jsonl', 'queries.jsonl', 'view.png']);
  });

  it('replaces a caller object list that misses a file', async () => {
    const base = input();
    const { manifest } = await buildSigned({ ...base, manifest: { ...base.manifest, objects: [] } });
    expect(manifest.objects).toHaveLength(3);
  });

  it('writes a partial capture and its unavailable references as given', async () => {
    const base = input();
    const { manifest } = await buildSigned({ ...base, manifest: { ...base.manifest, completeness: { partial: true, unavailableEvidenceRefs: ['ev-9'] } } });
    expect(manifest.completeness).toEqual({ partial: true, unavailableEvidenceRefs: ['ev-9'] });
  });

  it('counts a pack with no element at zero', async () => {
    expect((await buildSigned(input({ elements: [], evidence: [] }))).manifest.counts).toEqual({ nodes: 0, edges: 0, evidenceRefs: 0 });
  });
});
