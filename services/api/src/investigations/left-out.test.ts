import { MAX_DRAFT_DOCUMENT_BYTES } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { keepLeftOut } from './left-out.js';
import type { Documents } from './visible-items.js';

type Layout = Documents['layout'];
type Filters = Documents['queryContext']['filters'];

const node = (id: string, groupId: string | null = null): Layout['nodes'][number] => ({ t: 'Widget', id, pinned: false, hidden: false, groupId });
const group = (id: string, members: readonly string[]): Layout['groups'][number] => ({ id, label: id, by: 'type', members: members.map((member) => ({ t: 'Widget', id: member })) });
const filter = (op: string, key = 'size'): Filters['properties'][number] => ({ on: 'relationship', type: 'HOLDS', key, op, kind: 'text', values: ['1'] });

function documents(nodes: Layout['nodes'], groups: Layout['groups'] = [], properties: Filters['properties'] = []): Documents {
  return {
    layout: { schemaVersion: 1, layout: 'force', nodes, edges: [], groups },
    queryContext: { schemaVersion: 1, loaded: { nodes: [], edges: [] }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties } },
  };
}

const keptOf = (stored: Documents, seen: Documents, sent: Documents) => keepLeftOut(stored, seen, sent, (filters) => filters);
const idsOf = (list: readonly { readonly id: string }[]): string[] => list.map((item) => item.id);

describe('what a person was not shown, put back beside what they send', () => {
  const stored = documents([node('h1'), node('a'), node('h2'), node('b'), node('h3')]);
  const seen = documents([node('a'), node('b')]);

  it.each([
    ['what they were shown', ['a', 'b'], ['h1', 'a', 'h2', 'b', 'h3']],
    ['one taken out', ['b'], ['h1', 'h2', 'b', 'h3']],
    ['one moved', ['b', 'a'], ['b', 'h3', 'h1', 'a', 'h2']],
    ['one added', ['a', 'b', 'new'], ['h1', 'a', 'h2', 'b', 'h3', 'new']],
    ['everything taken out', [], ['h1', 'h2', 'h3']],
  ])('keeps the stored order for %s', (_case, sent, expected) => {
    expect(idsOf(keptOf(stored, seen, documents(sent.map((id) => node(id)))).layout.nodes)).toEqual(expected);
  });

  it('puts back what the named view holds where the view has it, whatever was taken out and put back since', () => {
    const view = documents([node('a'), node('h'), node('b')]);
    const without = keptOf(view, documents([node('a'), node('b')]), documents([node('a')]));
    const based = { stored: view, shown: documents([node('a'), node('b')]).layout };
    expect(idsOf(keepLeftOut(without, documents([node('a')]), documents([node('a'), node('b')]), (filters) => filters, based).layout.nodes)).toEqual(['a', 'h', 'b']);
  });

  const shownAs = documents([node('a'), node('b')]);
  it.each([
    ['it was taken out of the draft', documents([node('b')]), 'hidden'],
    ['it was moved into a group of theirs', documents([node('a', 'mine'), node('b')], [group('mine', ['a'])]), 'hidden'],
    ['the draft already held it in no group', shownAs, null],
  ])('returns a node to the group they are not shown by the named view where %s', (_case, held, expected) => {
    const view = { stored: documents([node('a', 'hidden'), node('b')], [group('hidden', ['a'])]), shown: shownAs.layout };
    const { layout } = keepLeftOut(held, held, shownAs, (filters) => filters, view);
    expect(layout.nodes.find((each) => each.id === 'a')?.groupId).toBe(expected);
    expect(layout.groups.map((each) => each.id)).toEqual(expected === null ? [] : [expected]);
  });

  it('keeps a group, and a member of a group, where each was stored', () => {
    const members = [node('h1'), node('a'), node('h2'), node('b'), node('h3'), node('c')];
    const grouped = documents(members, [group('first', ['h1']), group('second', ['a', 'h2', 'b']), group('third', ['h3']), group('fourth', ['c'])]);
    const shown = documents([node('a'), node('b'), node('c')], [group('second', ['a', 'b']), group('fourth', ['c'])]);
    expect(keptOf(grouped, shown, shown).layout.groups).toEqual(grouped.layout.groups);
  });

  it('takes the filter they set for a property in place of one kept for it, and keeps the others', () => {
    const kept = documents([], [], [filter('between'), filter('between', 'age')]);
    const sent = documents([], [], [filter('in')]);
    expect(keptOf(kept, documents([]), sent).queryContext.filters.properties).toEqual([filter('in'), filter('between', 'age')]);
  });

  it('holds the members they are not shown of a group they are shown to the room of what is kept', () => {
    const long = (at: number) => `${String(at)}-${'x'.repeat(10_000)}`;
    let held = documents([node('a')], [group('mine', ['a'])]);
    const shown = held;
    for (let round = 0; round < 3; round += 1) {
      const members = [...held.layout.groups.flatMap((each) => idsOf(each.members)), ...Array.from({ length: 60 }, (_, at) => long(round * 100 + at))];
      held = keptOf(documents([node('a')], [group('mine', members)]), shown, shown);
    }
    const [mine] = held.layout.groups;
    expect(idsOf(mine?.members ?? [])).toContain('a');
    expect(Buffer.byteLength(JSON.stringify(held.layout))).toBeLessThan(MAX_DRAFT_DOCUMENT_BYTES + 10_000);
  });
});
