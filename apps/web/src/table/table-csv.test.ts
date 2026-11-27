import { TABLE_HEADINGS } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { COLUMN_COPY } from './column-copy.js';
import { TABLE_COPY } from './copy.js';
import { shownColumns } from './columns.js';
import { entityPropertyColumns } from './property-columns.js';
import { entityRows, relationshipRows } from './row-model.js';
import { PACKS, packEdge, packNode, packOf, textProperty } from './table-kit.js';
import { tableCopyOf } from './table-csv.js';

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
    const copy = tableCopyOf({ tab: 'entities', columns, entityRows: entityRows(listed, edges, pack.profile), relationshipRows: [], loaded, profile: pack.profile, sourceName: 'Source A' });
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
    const copy = tableCopyOf({ tab: 'relationships', columns, entityRows: entityRows(shownNodes, edges, pack.profile), relationshipRows: relationshipRows([edges[0], edges[1]].flatMap((edge) => (edge === undefined ? [] : [edge])), shownNodes, pack.profile), loaded, profile: pack.profile, sourceName: 'Source A' });
    const lines = copy.text.split('\r\n');
    expect(lines[0]).toBe('"Relationship","From","To","Origin","Last observed (UTC)"');
    expect(lines[1]).toBe('"link-a","Title A-1","Title N-2","Stored","2026-10-05T07:30:00Z"');
    expect(lines[2]).toBe('"link-a","Title A-1","C-1","Stored",');
    expect(second.type).not.toBe(first.type);
  });

  it('copies only the heading row when no row is listed', () => {
    const columns = shownColumns('entities', { entities: {}, relationships: {} });
    expect(tableCopyOf({ tab: 'entities', columns, entityRows: [], relationshipRows: [], loaded, profile: pack.profile, sourceName: 's' })).toMatchObject({ rows: 0, text: `${columns.map((spec) => `"${spec.label}"`).join(',')}\r\n` });
  });
});
