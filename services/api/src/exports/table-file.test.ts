import { tableColumnOf, type GraphEdge, type GraphNode, type GraphProperty, type SourceProfile, type TableColumn } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { buildSourceProfile } from '../registry/profile.js';
import { PACKS, packSource } from '../testing/pack-fixtures.js';
import { exportHeaderOf } from './header.js';
import { endsOfRead, entitiesTableFileOf, tableLineOf } from './table-file.js';

const HOSTILE = ['=HYPERLINK("http://bad.example.test","x")', '+1+1', '-2+3', '@SUM(A1)', '\tlead', '\rlead', '  =after spaces', '＝FULLWIDTH', '-12'];

const header = (rows: number) => exportHeaderOf({ source: 'demo', exportedAt: new Date(Date.UTC(2026, 10, 27, 9, 40, 12)), shown: rows, notRetrieved: { value: 0, quality: 'exact', scope: 'loaded' }, uncounted: 0, maskedFields: 0, requested: false, omitted: false, table: tableLineOf('entities', rows) });

const property = (key: string, value: unknown, dataClass: GraphProperty['dataClass'] = 'text'): GraphProperty => ({ key, value, dataClass, masked: false });

/** A synthetic entity of the type, holding `values` for the type's properties. */
function nodeOf(type: SourceProfile['entityTypes'][number], stableId: string, title: string, values: readonly GraphProperty[]): GraphNode {
  return { ref: { sourceId: 'demo', entityType: type.type, stableId }, display: { title, type: type.type }, properties: [...values], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } };
}

/** The data lines of a file: everything after the header lines and the heading row, the byte order mark removed. */
const linesOf = (bytes: Buffer): readonly string[] => bytes.toString('utf8').replace(/^﻿/, '').split('\r\n').filter((line) => line.length > 0);

describe.each(PACKS)('the Entities table file on the %s pack', (pack) => {
  const profile = buildSourceProfile(packSource(pack));
  const [type] = profile.entityTypes;
  if (type === undefined) throw new Error('the pack maps an entity type');
  const [first, second] = type.properties;
  if (first === undefined || second === undefined) throw new Error('the type lists two properties');
  const columns: TableColumn[] = ['entity', 'type', 'source', `property:${first}`, `property:${second}`].map((id) => {
    const column = tableColumnOf('entities', id);
    if (column === undefined) throw new Error(`no column ${id}`);
    return column;
  });

  it('neutralises every hostile text so a spreadsheet never runs it, in the title and in a property', () => {
    const nodes = HOSTILE.map((text, index) => nodeOf(type, `S-${index}`, text, [property(first, text)]));
    const lines = linesOf(entitiesTableFileOf(header(nodes.length), columns, nodes, { profile, sourceName: 'demo' }));
    const rows = lines.slice(header(nodes.length).lines.length + 1);
    expect(rows).toHaveLength(HOSTILE.length);
    for (const [index, text] of HOSTILE.entries()) {
      const quoted = `"'${text.replace(/"/g, '""')}"`;
      expect(rows[index]?.startsWith(quoted)).toBe(true);
      expect(rows[index]).toContain(`,${quoted},`);
    }
  });

  it('writes a number as a number, a negative one included, and an empty cell for a property with no value', () => {
    const nodes = [nodeOf(type, 'N-1', 'Named', [property(first, -12, 'number')]), nodeOf(type, 'N-2', 'Other', [property(first, 3.5, 'number'), property(second, null)])];
    const rows = linesOf(entitiesTableFileOf(header(2), columns, nodes, { profile, sourceName: 'demo' })).slice(header(2).lines.length + 1);
    expect(rows[0]?.split(',').slice(3)).toEqual(['-12', '']);
    expect(rows[1]?.split(',').slice(3)).toEqual(['3.5', '']);
  });

  it('writes a large decimal without thousands separators, as the copy does', () => {
    const nodes = [nodeOf(type, 'N-3', 'Grouped', [property(first, 8740.2, 'number'), property(second, 1_234_567.5, 'number')])];
    const row = linesOf(entitiesTableFileOf(header(1), columns, nodes, { profile, sourceName: 'demo' })).slice(header(1).lines.length + 1)[0];
    expect(row).toBe(`"Grouped","${type.displayName}","demo",8740.2,1234567.5`);
  });

  it('writes a zoned date time in UTC to the second and begins with the header lines, the table line and the shown headings', () => {
    const nodes = [nodeOf(type, 'T-1', 'Timed', [property(first, '2026-10-28T11:40:12.250+02:00', 'dateTime')])];
    const lines = linesOf(entitiesTableFileOf(header(1), columns, nodes, { profile, sourceName: 'demo' }));
    expect(lines.slice(0, 6)).toEqual(['"# source: demo"', '"# exported time: 27 Nov 2026, 09:40:12 UTC"', '"# scope: current view (partial)"', expect.stringMatching(/^"# coverage: 1 shown/), '"# masking: off"', '"# table: Entities · 1 row"']);
    const display = type.propertyDisplay ?? {};
    const name = (key: string) => `${display[key]?.label ?? key}${display[key]?.unit === undefined ? '' : ` (${display[key]?.unit ?? ''})`}`;
    expect(lines[6]).toBe(['Entity', 'Type', 'Source', name(first), name(second)].map((heading) => `"${heading}"`).join(','));
    expect(lines[7]).toBe(`"Timed","${type.displayName}","demo","2026-10-28T09:40:12Z",`);
  });
});

describe('the ends of a Relationships table export', () => {
  const end = (stableId: string) => ({ sourceId: 'demo', entityType: 't', stableId });
  const nodeAt = (stableId: string): GraphNode => ({ ref: end(stableId), display: { title: stableId, type: 't' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
  const edgeBetween = (from: string, to: string): GraphEdge => ({ ref: { sourceId: 'demo', type: 'R', from: 't', to: 't', stableId: `${from}-${to}` }, type: 'R', from: end(from), to: end(to), direction: 'from-to', semantics: 'stored', properties: [], evidenceRefs: [], qualityFlags: [] });

  it('takes one read end for a relationship with the same entity at both ends', () => {
    expect(endsOfRead([edgeBetween('A', 'A')], [nodeAt('A')])?.size).toBe(1);
  });

  it('refuses read ends that leave an end out or add one', () => {
    expect(endsOfRead([edgeBetween('A', 'B')], [nodeAt('A')])).toBeUndefined();
    expect(endsOfRead([edgeBetween('A', 'B')], [nodeAt('A'), nodeAt('B'), nodeAt('C')])).toBeUndefined();
    expect(endsOfRead([edgeBetween('A', 'B')], [nodeAt('B'), nodeAt('A')])?.size).toBe(2);
  });
});
