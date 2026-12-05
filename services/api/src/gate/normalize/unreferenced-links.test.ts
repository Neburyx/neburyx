import { MAX_STABLE_ID_BYTES, unreferencedLinkSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { context, plainNode, plainRelationship } from '../../testing/normalize-fixtures.js';
import { normalizeExpansion } from './expansion.js';

/** A relationship whose far end has no reference is told by type, direction and far entity type, and never by anything of the far end's ID. */
const over = (bytes: number): string => 'z'.repeat(bytes);
const anchor = plainNode(['Person'], { personId: 'p1' }, 'anchor');
const page = (far: object, extra: Readonly<Record<string, unknown>>, params: Record<string, string> = { entityType: 'person', neighborType: 'person' }) =>
  normalizeExpansion({ ...context(), params }, [{ ...extra, a: anchor, m: far }]);
const stored = (far: ReturnType<typeof plainNode>) => page(far, { phase: 0, dir: 'out', rtype: 'KNOWS', rel: plainRelationship('KNOWS', anchor, far, { linkId: 'l1' }) });

describe('a relationship whose far end has a stable ID over the identifier cap', () => {
  it.each([MAX_STABLE_ID_BYTES + 1, 4000])('is listed by type, direction and far entity type, with the ID nowhere in the page (%i bytes)', (bytes) => {
    const id = over(bytes);
    const result = stored(plainNode(['Person'], { personId: id }));
    expect(result.unreferencedLinks).toEqual([{ type: 'KNOWS', direction: 'out', farEntityType: 'person', reason: 'stable-id-over-bound' }]);
    expect(result.endsOverBound).toBe(1);
    const text = JSON.stringify(result);
    expect(text).not.toContain(id);
    for (let at = 0; at + 20 <= id.length; at += 97) expect(text).not.toContain(id.slice(at, at + 20));
  });

  it('is grouped and counted by members: an aggregate row adds its members, and the sum is endsOverBound', () => {
    const far = plainNode(['Person'], { personId: over(MAX_STABLE_ID_BYTES + 1) });
    const result = page(far, { phase: 1, dir: 'in', rtype: 'MADE_BY', members: 3 }, { entityType: 'person', neighborType: 'gadget' });
    expect(result.unreferencedLinks).toEqual([]);
    const gadgetAnchor = plainNode(['Gadget'], { gadgetId: 'g1' }, 'g');
    const made = normalizeExpansion({ ...context(), params: { entityType: 'gadget', neighborType: 'person' } }, [{ phase: 1, dir: 'out', rtype: 'MADE_BY', members: 3, a: gadgetAnchor, m: far }]);
    expect(made.unreferencedLinks).toEqual([{ type: 'MADE_BY', direction: 'out', farEntityType: 'person', reason: 'stable-id-over-bound', members: 3 }]);
    expect(made.endsOverBound).toBe(3);
    expect(made.unreferencedLinks.reduce((sum, link) => sum + (link.members ?? 1), 0)).toBe(made.endsOverBound);
  });

  it('is neither listed nor counted when the mapping has no such relationship between those types, so nothing names a type the viewer would not see', () => {
    const hiddenType = 'Secret';
    const far = plainNode([hiddenType], { secretId: over(MAX_STABLE_ID_BYTES + 1) });
    const result = page(far, { phase: 0, dir: 'out', rtype: 'KNOWS', rel: plainRelationship('KNOWS', anchor, far, { linkId: 'l2' }) }, { entityType: 'person', neighborType: 'secret' });
    expect(result.unreferencedLinks).toEqual([]);
    expect(result.endsOverBound).toBe(0);
    const text = JSON.stringify(result).toLowerCase();
    expect(text).not.toContain('secret');
    const wrongType = normalizeExpansion({ ...context(), params: { entityType: 'person', neighborType: 'person' } }, [
      { phase: 0, dir: 'out', rtype: 'HIDDEN_REL', a: anchor, m: plainNode(['Person'], { personId: over(MAX_STABLE_ID_BYTES + 1) }), rel: plainRelationship('HIDDEN_REL', anchor, plainNode(['Person'], {}), {}) },
    ]);
    expect(wrongType.unreferencedLinks).toEqual([]);
    expect(wrongType.endsOverBound).toBe(0);
    expect(JSON.stringify(wrongType)).not.toContain('HIDDEN_REL');
  });

  it('counts a relationship read twice once', () => {
    const far = plainNode(['Person'], { personId: over(MAX_STABLE_ID_BYTES + 1) });
    const rel = plainRelationship('KNOWS', anchor, far, { linkId: 'l3' });
    const row = { phase: 0, dir: 'out', rtype: 'KNOWS', rel, a: anchor, m: far };
    const result = normalizeExpansion({ ...context(), params: { entityType: 'person', neighborType: 'person' } }, [row, row]);
    expect(result.endsOverBound).toBe(1);
  });

  it('property: random over-cap IDs never reach the page, and the schema takes no field that could carry one', () => {
    for (let run = 0; run < 40; run += 1) {
      const id = Array.from({ length: MAX_STABLE_ID_BYTES + 1 + Math.floor(Math.random() * 3000) }, () => String.fromCharCode(33 + Math.floor(Math.random() * 90))).join('');
      const text = JSON.stringify(stored(plainNode(['Person'], { personId: id })));
      expect(text).not.toContain(id.slice(0, 20));
      expect(text).not.toContain(id.slice(-20));
    }
    const link = { type: 'KNOWS', direction: 'out', farEntityType: 'person', reason: 'stable-id-over-bound' };
    expect(unreferencedLinkSchema.safeParse(link).success).toBe(true);
    for (const key of ['stableId', 'title', 'from', 'to']) expect(unreferencedLinkSchema.safeParse({ ...link, [key]: 'x' }).success).toBe(false);
  });
});
