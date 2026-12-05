import { describe, expect, it } from 'vitest';
import { cutCellText, guardedText } from './csv-cell.js';
import { exportRequestSchema } from './exports.js';
import type { GraphEdge, GraphNode, GraphProperty } from './graph.js';
import { sourceProfileSchema, type SourceProfile } from './profile.js';
import { aggregateOriginText, entityTableCells, relationshipOriginText, relationshipTableCells, latestObservedOf, loadedNeighborCountsOf, tableEntityKey, tableColumnOf, tableCsvLines, tableHeadings, tableInstantText, type TableColumn } from './table-csv.js';

const profile: SourceProfile = sourceProfileSchema.parse({
  sourceId: 's',
  synthetic: true,
  vocabulary: { caseRef: null },
  entityTypes: [
    { type: 't1', label: 'T1', displayName: 'Type one', keyed: false, stableIdProperty: 'id', keyProperties: ['id', 'when'], properties: ['id', 'when', 'size', 'note'], propertyDisplay: { size: { label: 'Size', unit: 'kg' } }, icon: 'generic', title: '{id}', titleUsesPii: false, stateProperty: null, searchable: [], pii: [], filterable: [] },
    { type: 't2', label: 'T2', displayName: 'Type two', keyed: false, stableIdProperty: 'id', keyProperties: [], properties: ['id', 'size'], propertyDisplay: { size: { label: 'Weight', unit: 'kg' } }, icon: 'generic', title: '{id}', titleUsesPii: false, stateProperty: null, searchable: [], pii: [], filterable: [] },
  ],
  relationshipTypes: [],
  derivedRules: [],
  presets: [],
  mappingExcerpt: '',
});

const property = (key: string, value: unknown, dataClass: GraphProperty['dataClass'] = 'text', masked = false): GraphProperty => ({ key, value, dataClass, masked });
const node = (type: string, properties: readonly GraphProperty[]): GraphNode => ({ ref: { sourceId: 's', entityType: type, stableId: 'X-1' }, display: { title: 'Title', type }, properties: [...properties], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const columns = (...ids: string[]): TableColumn[] => ids.map((id) => tableColumnOf('entities', id) ?? { kind: 'property', key: '?' });

describe('the shared table cell rule', () => {
  it('knows each tab its own built-in columns and any non-empty property key', () => {
    expect(tableColumnOf('entities', 'neighbors')).toEqual({ kind: 'builtIn', id: 'neighbors' });
    expect(tableColumnOf('relationships', 'neighbors')).toBeUndefined();
    expect(tableColumnOf('entities', 'origin')).toBeUndefined();
    expect(tableColumnOf('entities', 'property:size')).toEqual({ kind: 'property', key: 'size' });
    expect(tableColumnOf('entities', 'property:')).toBeUndefined();
  });

  it('writes the read values: the title, the type, the key properties joined, a number, a UTC time and a mask as it came', () => {
    const read = node('t1', [property('id', 'X-1'), property('when', '2026-10-28T11:40:12+02:00[Europe/Paris]', 'dateTime'), property('size', -4.5, 'number'), property('note', 'J••• D•••', 'name', true)]);
    const cells = entityTableCells({ node: read, state: 'read', title: 'Title', typeName: 'Type one' }, columns('entity', 'type', 'keyProperty', 'source', 'property:size', 'property:note'), { profile, sourceName: 'Source A' });
    expect(cells).toEqual([
      { kind: 'text', text: 'Title' },
      { kind: 'text', text: 'Type one' },
      { kind: 'text', text: 'X-1 · 2026-10-28T09:40:12Z' },
      { kind: 'text', text: 'Source A' },
      { kind: 'number', value: -4.5 },
      { kind: 'text', text: 'J••• D•••' },
    ]);
  });

  it('leaves a cell empty for a missing value, a type that does not list the property, an item not read and an unmapped one, and with no computed value', () => {
    const empty = { kind: 'empty' };
    const row = (state: 'read' | 'notRead' | 'unmapped', type = 't1') => entityTableCells({ node: node(type, [property('id', 'X-1'), property('size', null)]), state, title: 'T', typeName: 'T' }, columns('property:size', 'property:note', 'lastObserved', 'neighbors'), { profile, sourceName: 's' });
    expect(row('read')).toEqual([empty, empty, empty, empty]);
    expect(row('notRead')).toEqual([empty, empty, empty, empty]);
    expect(row('unmapped')).toEqual([empty, empty, empty, empty]);
    expect(row('read', 't2')).toEqual([empty, empty, empty, empty]);
  });

  it('names a property column by the label and unit the listing types agree on, else by its key', () => {
    expect(tableHeadings(columns('entity', 'property:size', 'property:note'), profile.entityTypes.slice(0, 1))).toEqual(['Entity', 'Size (kg)', 'note']);
    expect(tableHeadings(columns('property:size'), profile.entityTypes)).toEqual(['size (kg)']);
  });

  it('guards text against spreadsheet formulas and leaves numbers as numbers', () => {
    expect(tableCsvLines(['=A'], [[{ kind: 'text', text: '-12' }, { kind: 'number', value: -12 }, { kind: 'empty' }, { kind: 'text', text: '@x' }]])).toEqual([`"'=A"`, `"'-12",-12,,"'@x"`]);
  });

  it('writes numbers without thousands separators, whatever the screen shows, and a number held as text as that text', () => {
    const cells = [{ kind: 'number', value: 8740.2 }, { kind: 'number', value: 1_234_567.5 }, { kind: 'number', value: -12_000 }, { kind: 'text', text: '8740.20' }] as const;
    expect(tableCsvLines(['n'], [cells])[1]).toBe('8740.2,1234567.5,-12000,"8740.20"');
  });

  it('words an aggregate with its count quality, and writes an instant to the second', () => {
    expect(aggregateOriginText({ value: 1_200, quality: 'lowerBound', scope: 'members' })).toBe('Aggregate · ≥ 1,200 members · lower bound');
    expect(aggregateOriginText({ value: 1, quality: 'exact', scope: 'members' })).toBe('Aggregate · 1 member · exact');
    expect(tableInstantText(Date.UTC(2026, 9, 28, 9, 40, 12, 999))).toBe('2026-10-28T09:40:12Z');
  });
});

describe('a value or title over the byte limit in a table cell', () => {
  const cut = (key: string, value: unknown, dataClass: GraphProperty['dataClass'] = 'text'): GraphProperty => ({ ...property(key, value, dataClass), truncated: { limit: 32 } });
  const row = (read: GraphNode, title = 'Title') => entityTableCells({ node: read, state: 'read', title, typeName: 'Type one' }, columns('entity', 'keyProperty', 'property:size', 'property:note'), { profile, sourceName: 's' });

  it('keeps a value as it was when nothing was cut, with no marker', () => {
    expect(row(node('t1', [property('id', 'X-1'), property('size', 4, 'number'), property('note', 'plain')]))).toEqual([
      { kind: 'text', text: 'Title' },
      { kind: 'text', text: 'X-1' },
      { kind: 'number', value: 4 },
      { kind: 'text', text: 'plain' },
    ]);
  });

  it('marks a cut text after its start and writes a value left out as the marker alone, never as an empty or whole value; the columns stay the same', () => {
    const read = node('t1', [property('id', 'X-1'), cut('when', 'start of a long'), cut('size', undefined, 'number'), cut('note', 'start of a note')]);
    expect(row(read)).toEqual([
      { kind: 'text', text: 'Title' },
      { kind: 'text', text: 'X-1 · start of a long [cut at 32 bytes]' },
      { kind: 'text', text: '[left out: over 32 bytes]' },
      { kind: 'text', text: 'start of a note [cut at 32 bytes]' },
    ]);
    expect(tableCsvLines(tableHeadings(columns('entity', 'keyProperty', 'property:size', 'property:note'), profile.entityTypes.slice(0, 1)), [row(read)])[0]).toBe('"Entity","Key property","Size (kg)","note"');
  });

  it('marks a cut title of a read entity and of a relationship end, and not the placeholder of an item that was not read', () => {
    const titled: GraphNode = { ...node('t1', [property('id', 'X-1')]), display: { title: 'A long title', type: 't1', truncated: { limit: 32 } } };
    expect(row(titled, 'A long title')[0]).toEqual({ kind: 'text', text: 'A long title [cut at 32 bytes]' });
    expect(entityTableCells({ node: titled, state: 'notRead', title: 'Not read', typeName: 'T' }, columns('entity'), { profile, sourceName: 's' })).toEqual([{ kind: 'text', text: 'Not read' }]);
    const edge: GraphEdge = { ref: { sourceId: 's', type: 'R', from: 't1', to: 't1', stableId: 'E-1' }, from: titled.ref, to: titled.ref, type: 'R', direction: 'from-to', semantics: 'stored', properties: [], evidenceRefs: [], qualityFlags: [] };
    const ends = new Map([[tableEntityKey(titled.ref), { node: titled, title: 'A long title' }]]);
    const from = tableColumnOf('relationships', 'from') ?? { kind: 'property', key: '?' };
    expect(relationshipTableCells({ edge, state: 'read', name: 'R', origin: 'Stored', lastObserved: undefined }, [from], { profile, sourceName: 's', ends })).toEqual([{ kind: 'text', text: 'A long title [cut at 32 bytes]' }]);
  });

  it('writes no marker on a masked value, which is never cut', () => {
    const masked: GraphProperty = { ...property('note', '••••••', 'name', true), truncated: { limit: 32 } };
    expect(row(node('t1', [property('id', 'X-1'), masked]))[3]).toEqual({ kind: 'text', text: '••••••' });
  });

  it('never opens a formula with the marker, and guards a cut text that starts with one', () => {
    expect(guardedText(cutCellText(undefined, 32))).toBe(cutCellText(undefined, 32));
    expect(guardedText(cutCellText('plain', 32))).toBe('plain [cut at 32 bytes]');
    expect(cutCellText('plain', 1024)).toBe('plain [cut at 1,024 bytes]');
    expect(cutCellText(undefined, 16384)).toBe('[left out: over 16,384 bytes]');
    expect(tableCsvLines(['note'], [[{ kind: 'text', text: cutCellText('=1+1', 32) }]])[1]).toBe('"\'=1+1 [cut at 32 bytes]"');
  });
});

describe('the table-csv export request', () => {
  const entity = { sourceId: 's', entityType: 't1', stableId: 'X-1' };
  const base = { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity'], rows: [entity] };

  it('takes references and column ids only', () => {
    expect(exportRequestSchema.safeParse(base).success).toBe(true);
    expect(exportRequestSchema.safeParse({ ...base, mask: true }).success).toBe(true);
  });

  it.each([
    ['a value field', { ...base, values: ['x'] }],
    ['the JSON format', { ...base, format: 'json' }],
    ['a summary token', { ...base, summaryToken: 't' }],
    ['no row', { ...base, rows: [] }],
    ['no column', { ...base, columns: [] }],
    ['a relationship row on the Entities tab', { ...base, rows: [{ sourceId: 's', type: 'R', from: 't1', to: 't2', stableId: 'L-1' }] }],
    ['an entity row on the Relationships tab', { ...base, tab: 'relationships' }],
  ])('refuses %s', (_name, body) => {
    expect(exportRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe('the computed columns', () => {
  const end = (stableId: string) => ({ sourceId: 's', entityType: 't1', stableId });
  const edge = (from: string, to: string, times: Partial<Pick<GraphEdge, 'observedAt' | 'observedFirst' | 'observedLast'>> = {}, derived = false): GraphEdge => ({
    ref: { sourceId: 's', type: 'R', from: 't1', to: 't1', stableId: `${from}-${to}` },
    type: 'R',
    from: end(from),
    to: end(to),
    direction: 'from-to',
    properties: [],
    evidenceRefs: [],
    qualityFlags: [],
    semantics: derived ? 'derived' : 'stored',
    ...(derived ? { derivation: { ruleId: 'r', ruleVersion: 1, supportingEdgeRefs: [] } } : {}),
    ...times,
  });
  const key = (stableId: string) => tableEntityKey(end(stableId));

  it('takes the latest observed time at either end, and none for an undated entity', () => {
    const latest = latestObservedOf([edge('A', 'B', { observedAt: '2026-10-01T00:00:00Z' }), edge('B', 'C', { observedFirst: '2026-09-01T00:00:00Z', observedLast: '2026-10-03T12:00:00+02:00' }), edge('C', 'D')]);
    expect(latest.get(key('A'))).toBe(Date.UTC(2026, 9, 1));
    expect(latest.get(key('B'))).toBe(Date.UTC(2026, 9, 3, 10));
    expect(latest.has(key('D'))).toBe(false);
  });

  it('words the Origin of a stored, a rule-derived, an unstated and an aggregate relationship as the table does', () => {
    expect(relationshipOriginText(edge('A', 'B'))).toBe('Stored');
    expect(relationshipOriginText(edge('A', 'B', {}, true))).toBe('Rule-derived · r v1');
    expect(relationshipOriginText({ ...edge('A', 'B'), semantics: 'unknown' })).toBe('Origin not stated');
    expect(relationshipOriginText({ ...edge('A', 'B'), ref: { sourceId: 's', aggregate: { type: 'R', from: end('A'), to: end('B') } }, memberCount: { value: 42, quality: 'exact', scope: 'members' } })).toBe('Aggregate · 42 members · exact');
  });

  it('counts distinct loaded neighbours, leaving out rule-derived relationships, loops and ends that are not loaded', () => {
    const loaded = new Set(['A', 'B', 'C'].map(key));
    const counts = loadedNeighborCountsOf(loaded, [edge('A', 'B'), edge('B', 'A'), edge('A', 'A'), edge('A', 'C', {}, true), edge('C', 'Z')]);
    expect([counts.get(key('A')), counts.get(key('B')), counts.get(key('C'))]).toEqual([1, 1, 0]);
  });
});
