import { TABLE_HEADINGS } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { COLUMN_COPY } from './column-copy.js';
import { TABLE_COPY } from './copy.js';
import { shownColumns } from './columns.js';
import { entityPropertyColumns } from './property-columns.js';
import { entityRows, relationshipRows } from './row-model.js';
import { PACKS, packEdge, packNode, packOf, textProperty } from './table-kit.js';
import { tableCopyOf, tableExportRequestOf } from './table-csv.js';

const HOSTILE = '=HYPERLINK("http://bad.example.test","x")';

describe('the built-in headings', () => {
  it('are the words the table draws, so a copy and a file name them alike', () => {
    expect(TABLE_HEADINGS).toEqual({
      entity: TABLE_COPY.entity,
      type: TABLE_COPY.type,
      keyProperty: TABLE_COPY.keyProperty,
      lastObserved: TABLE_COPY.lastObserved,
      source: COLUMN_COPY.source,
      neighbors: COLUMN_COPY.neighbors,
      relationship: TABLE_COPY.relationship,
      from: TABLE_COPY.from,
      to: TABLE_COPY.to,
      origin: TABLE_COPY.origin,
    });
  });
});

describe.each(PACKS)('Copy table as CSV on the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const [key] = first.keys;
  if (key === undefined) throw new Error('the type has a key property');
  const a = packNode('A-1', first.type, [textProperty(key, HOSTILE)]);
  const b = packNode('N-2', first.type, [textProperty(key, '-12'), { key: first.keys[1] ?? key, value: 'J••• D•••', dataClass: 'name', masked: true }]);
  const c = packNode('C-1', second.type);
  const edges = [packEdge('L-1', a, b, '2026-10-05T09:30:00+02:00'), packEdge('L-2', a, c), packEdge('L-3', b, c, '2026-10-01T00:00:00Z')];
  const loaded = { nodes: [a, b, c], edges };
  const listed = [b, a];

  it('carries the listed rows in their order and the shown columns, guarding text a spreadsheet would run', () => {
    const choices = { entities: { source: true, neighbors: true }, relationships: {} };
    const columns = shownColumns('entities', choices, entityPropertyColumns(pack.profile, loaded.nodes));
    const copy = tableCopyOf({ tab: 'entities', columns, entityRows: entityRows(listed, edges, pack.profile), relationshipRows: [], shownRows: 2, loaded, profile: pack.profile, sourceName: 'Source A' });
    const lines = copy.text.split('\r\n');
    expect(lines[0]).toBe(columns.map((spec) => `"${spec.label}"`).join(','));
    expect(lines[1]).toBe(`"Title N-2","${first.label}","'-12 · J••• D•••","2026-10-05T07:30:00Z","Source A",2`);
    expect(lines[2]).toBe(`"Title A-1","${first.label}","'${HOSTILE.replace(/"/g, '""')}","2026-10-05T07:30:00Z","Source A",2`);
    expect(lines[3]).toBe('');
    expect(copy).toMatchObject({ rows: 2, columns: columns.length });
  });

  it('copies the Relationships tab with the ends named as the table names them and an empty cell for no time', () => {
    const choices = { entities: {}, relationships: {} };
    const columns = shownColumns('relationships', choices);
    const shownNodes = [a, b];
    const copy = tableCopyOf({ tab: 'relationships', columns, entityRows: entityRows(shownNodes, edges, pack.profile), shownRows: 2, relationshipRows: relationshipRows([edges[0], edges[1]].flatMap((edge) => (edge === undefined ? [] : [edge])), shownNodes, pack.profile), loaded, profile: pack.profile, sourceName: 'Source A' });
    const lines = copy.text.split('\r\n');
    expect(lines[0]).toBe('"Relationship","From","To","Origin","Last observed (UTC)"');
    expect(lines[1]).toBe('"link-a","Title A-1","Title N-2","Stored","2026-10-05T07:30:00Z"');
    expect(lines[2]).toBe('"link-a","Title A-1","C-1","Stored",');
    expect(second.type).not.toBe(first.type);
  });

  it('copies only the heading row when no row is listed', () => {
    const columns = shownColumns('entities', { entities: {}, relationships: {} });
    expect(tableCopyOf({ tab: 'entities', columns, entityRows: [], relationshipRows: [], shownRows: 2, loaded, profile: pack.profile, sourceName: 's' })).toMatchObject({ rows: 0, text: `${columns.map((spec) => `"${spec.label}"`).join(',')}\r\n` });
  });

  it('asks for the listed rows in order and the shown columns, with the supports of the computed columns and only their loaded ends, never a value', () => {
    const outside = packNode('Z-9', second.type);
    const reaching = packEdge('L-9', a, outside);
    const edgesWithOutside = [...edges, reaching];
    const choices = { entities: { neighbors: true }, relationships: {} };
    const columns = shownColumns('entities', choices, entityPropertyColumns(pack.profile, loaded.nodes));
    const { request, sent } = tableExportRequestOf({ tab: 'entities', columns, entityRows: entityRows([b, a], edgesWithOutside, pack.profile), relationshipRows: [], shownRows: 2, loaded: { nodes: loaded.nodes, edges: edgesWithOutside }, profile: pack.profile, sourceName: 's' }, true);
    expect(request).toEqual({
      kind: 'table-csv',
      format: 'csv',
      tab: 'entities',
      columns: columns.map((spec) => spec.id),
      rows: [b.ref, a.ref],
      supporting: { edges: [...edges, reaching].map((edge) => edge.ref), aggregates: [], loaded: [c.ref] },
      mask: true,
    });
    expect(sent).toEqual({ tab: 'entities', entities: 2, relationships: 0, aggregated: 0, supportingRelationships: 4, supportingAggregates: 0, computed: ['Neighbors (loaded)', 'Last observed'] });
  });

  it('asks for the listed relationships with their ends, and no supports', () => {
    const columns = shownColumns('relationships', { entities: {}, relationships: {} });
    const listedEdges = [edges[1], edges[0]].flatMap((edge) => (edge === undefined ? [] : [edge]));
    const { request, sent } = tableExportRequestOf({ tab: 'relationships', columns, entityRows: [], shownRows: 2, relationshipRows: relationshipRows(listedEdges, loaded.nodes, pack.profile), loaded, profile: pack.profile, sourceName: 's' }, false);
    expect(request).toEqual({ kind: 'table-csv', format: 'csv', tab: 'relationships', columns: columns.map((spec) => spec.id), rows: listedEdges.map((edge) => edge.ref), ends: [a.ref, c.ref, b.ref] });
    expect(sent).toMatchObject({ entities: 3, relationships: 2, aggregated: 0 });
  });
});
