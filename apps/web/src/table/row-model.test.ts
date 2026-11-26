// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { UNMAPPED_FLAG } from '../draft/unmapped.js';
import { elementKey } from '../state/keys.js';
import { entityRows } from './row-model.js';
import { PACKS, packEdge, packNode, packOf, textProperty } from './table-kit.js';

describe.each(PACKS)('the entity rows of the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const [firstKey = '', secondKey = ''] = first.keys;

  it('name the type as the profile does and list the key properties in its order, saying what is unavailable', () => {
    const subject = packNode('e1', first.type, [textProperty(secondKey, 'later'), textProperty(firstKey, 'sooner')]);
    const [row] = entityRows([subject], [], pack.profile);
    expect(row?.title).toEqual({ text: 'Title e1', masked: false });
    expect(row?.typeName).toBe(first.label);
    expect(row?.keyValues.slice(0, 2).map((value) => value.text)).toEqual(['sooner', 'later']);
    expect(row?.keyValues).toHaveLength(first.keys.length);
    expect(row?.keyValues.slice(2).every((value) => value.text === 'unavailable')).toBe(true);
    expect(row?.lastObserved).toBeUndefined();
  });

  it('take the latest observed time of the loaded relationships at either end, shown or not, and none when no relationship is dated', () => {
    const subject = packNode('e1', first.type);
    const other = packNode('e2', second.type);
    const undated = packNode('e3', second.type);
    const edges = [
      packEdge('r1', subject, other, '2026-01-02T03:04:05Z'),
      packEdge('r2', other, subject, '2026-03-04T05:06:07Z'),
      packEdge('r3', undated, packNode('gone', second.type)),
    ];
    const rows = entityRows([subject, undated], edges, pack.profile);
    expect(rows.map((row) => row.lastObserved)).toEqual([Date.parse('2026-03-04T05:06:07Z'), undefined]);
  });

  it('take the last observed time of an aggregate, not its first', () => {
    const subject = packNode('e1', first.type);
    const edge = { ...packEdge('r1', subject, packNode('e2', second.type)), observedFirst: '2026-01-01T00:00:00Z', observedLast: '2026-02-01T00:00:00Z' };
    expect(entityRows([subject], [edge], pack.profile)[0]?.lastObserved).toBe(Date.parse('2026-02-01T00:00:00Z'));
  });

  it('keep a masked value as the server wrote it and say it is masked, in the title only when the title is built from personal data', () => {
    const masked = packNode('e1', first.type, [textProperty(firstKey, 'a••• b•••', true), textProperty(secondKey, 'plain')]);
    const [row] = entityRows([masked], [], pack.profile);
    expect(row?.keyValues[0]).toEqual({ text: 'a••• b•••', masked: true });
    expect(row?.keyValues[1]).toEqual({ text: 'plain', masked: false });
    expect(row?.title.masked).toBe(false);
    const personal = { ...pack.profile, entityTypes: pack.profile.entityTypes.map((entry) => ({ ...entry, titleUsesPii: true })) };
    expect(entityRows([masked], [], personal)[0]?.title.masked).toBe(true);
    expect(entityRows([packNode('e2', first.type, [textProperty(firstKey, 'plain')])], [], personal)[0]?.title.masked).toBe(false);
  });

  it('show an entity the mapping no longer describes as the canvas shows it, with no key values', () => {
    const gone = { ...packNode('e9', 'retired-type'), qualityFlags: [UNMAPPED_FLAG] };
    const [row] = entityRows([gone], [], pack.profile);
    expect(row?.key).toBe(elementKey(gone.ref));
    expect(row?.title.text).toBe('Unmapped item');
    expect(row?.typeName).toBe('No longer mapped');
    expect(row?.keyValues).toEqual([]);
  });

  it('fall back to the raw type name when the profile does not list the type', () => {
    const [row] = entityRows([packNode('e1', 'unlisted-type')], [], pack.profile);
    expect(row?.typeName).toBe('unlisted-type');
  });
});
