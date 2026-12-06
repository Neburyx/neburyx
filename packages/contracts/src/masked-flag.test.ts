import { describe, expect, it } from 'vitest';
import { nodeSchema } from './graph.js';
import { unreferencedHitSchema } from './search.js';

const node = (display: Record<string, unknown>) => ({ ref: { sourceId: 's', entityType: 'a', stableId: 'x' }, display: { title: 't', type: 'a', ...display }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const hit = (extra: Record<string, unknown>) => ({ entityType: 'a', title: 't', properties: [], reason: 'stable-id-over-bound', ...extra });

describe('the masked flag of a node title', () => {
  it('is accepted as true, and a node without it is accepted', () => {
    expect(nodeSchema.safeParse(node({ masked: true })).success).toBe(true);
    expect(nodeSchema.safeParse(node({})).success).toBe(true);
  });
  it.each([[false], ['true'], [1], [null]])('rejects %s', (masked) => {
    expect(nodeSchema.safeParse(node({ masked })).success).toBe(false);
  });
});

describe('the masked flag of an unreferenced hit', () => {
  it.each([[true], [false]])('is accepted as %s, and a hit without it is accepted', (masked) => {
    expect(unreferencedHitSchema.safeParse(hit({ masked })).success).toBe(true);
    expect(unreferencedHitSchema.safeParse(hit({})).success).toBe(true);
  });
  it.each([['true'], [1], [null]])('rejects %s', (masked) => {
    expect(unreferencedHitSchema.safeParse(hit({ masked })).success).toBe(false);
  });
});
