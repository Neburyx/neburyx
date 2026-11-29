// @vitest-environment node
import type { GraphNode, GraphProperty, SourceProfile } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { testProfile } from '../dev/test-profile.js';
import { UNAVAILABLE } from '../inspector/copy.js';
import { formatUtcUnzoned } from '../sources/health-facts.js';
import { edge, node, ref } from '../state/test-data.js';
import { entityReading, relationshipReading } from './cell-readings.js';
import { ENTITY_COLUMNS, RELATIONSHIP_COLUMNS, propertySpec, type ColumnSpec } from './columns.js';
import type { EntityRow, RelationshipRow } from './row-model.js';

const base = testProfile('a', ['one', 'two']);
const profile: SourceProfile = { ...base, entityTypes: base.entityTypes.map((entry) => ({ ...entry, properties: entry.type === 'one' ? ['p'] : [] })) };
const valued = (value: unknown, dataClass: GraphProperty['dataClass'], masked = false): GraphProperty => ({ key: 'p', value, dataClass, masked });
const item = (type: string, properties: readonly GraphProperty[]): GraphNode => ({ ...node('a', 'n1'), ref: ref('a', type, 'n1'), properties: [...properties] });

const column = (id: string, columns: readonly ColumnSpec[] = ENTITY_COLUMNS): ColumnSpec => {
  const found = columns.find((spec) => spec.id === id);
  if (found === undefined) throw new Error(`no column ${id}`);
  return found;
};
const property = propertySpec({ key: 'p' });

const row = (overrides: Partial<EntityRow> = {}): EntityRow => ({ key: 'a/one/n1', title: { text: 'N-1', masked: false }, typeName: 'ONE', keyValues: [], lastObserved: undefined, ...overrides });
const context = (nodes: readonly GraphNode[]) => ({ byKey: new Map(nodes.map((entry) => ['a/one/n1', entry])), neighbors: new Map([['a/one/n1', 3]]), sourceName: 'source one', profile });

describe('what an entity cell holds for narrowing', () => {
  it('holds a masked blank for a masked title or key value, never the mask text', () => {
    expect(entityReading(row({ title: { text: '•••', masked: true } }), column('entity'), context([]))).toEqual({ blank: 'masked' });
    expect(entityReading(row({ keyValues: [{ text: 'open', masked: false }, { text: '•••', masked: true }] }), column('keyProperty'), context([]))).toEqual({
      parts: [{ kind: 'text', value: 'open', text: 'open' }, { blank: 'masked' }],
    });
  });

  it('reads an unavailable key value as a word, not a value', () => {
    expect(entityReading(row({ keyValues: [{ text: UNAVAILABLE, masked: false }] }), column('keyProperty'), context([]))).toEqual({ parts: [{ blank: 'unavailable' }] });
  });

  it('holds no time as an empty blank, and a time as its instant with the text the table shows', () => {
    expect(entityReading(row(), column('lastObserved'), context([]))).toEqual({ blank: 'empty' });
    const instant = Date.parse('2026-10-28T09:40:12Z');
    expect(entityReading(row({ lastObserved: instant }), column('lastObserved'), context([]))).toEqual({ kind: 'number', value: instant, text: formatUtcUnzoned(instant) });
  });

  it('holds the loaded neighbors as a number and the source name as text', () => {
    expect(entityReading(row(), column('neighbors'), context([]))).toEqual({ kind: 'number', value: 3, text: '3' });
    expect(entityReading(row(), column('source'), context([]))).toEqual({ kind: 'text', value: 'source one', text: 'source one' });
  });

  it('holds a property value with its data class, a masked one as a blank, and the cell words as blanks', () => {
    expect(entityReading(row(), property, context([item('one', [valued('1200.5', 'number')])]))).toMatchObject({ kind: 'number', value: '1200.5' });
    expect(entityReading(row(), property, context([item('one', [valued('•••', 'text', true)])]))).toEqual({ blank: 'masked' });
    expect(entityReading(row(), property, context([item('one', [])]))).toEqual({ blank: 'empty' });
    expect(entityReading(row(), property, context([item('two', [])]))).toEqual({ blank: 'notMapped' });
  });
});

describe('what a relationship cell holds for narrowing', () => {
  const link = (overrides: Partial<RelationshipRow> = {}): RelationshipRow => ({ key: 'e1', name: 'LINKS', from: { text: 'N-1', masked: false }, to: { text: '•••', masked: true }, fromKey: 'a/one/n1', toKey: 'a/one/n2', origin: 'Aggregate · 42 members · exact', lastObserved: undefined, ...overrides });
  const links = { byKey: new Map([['e1', edge('a', 'e1', 'n1', 'n2')]]), sourceName: 'source one', profile };

  it('holds a masked end as a blank', () => {
    expect(relationshipReading(link(), column('to', RELATIONSHIP_COLUMNS), links)).toEqual({ blank: 'masked' });
    expect(relationshipReading(link(), column('from', RELATIONSHIP_COLUMNS), links)).toMatchObject({ text: 'N-1' });
  });

  it('chooses an origin by its kind while searching its whole text', () => {
    expect(relationshipReading(link(), column('origin', RELATIONSHIP_COLUMNS), links)).toEqual({ kind: 'text', value: 'Aggregate · 42 members · exact', text: 'Aggregate · 42 members · exact', choice: 'Aggregate' });
  });
});
