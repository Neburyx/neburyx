import { SENSITIVE_TITLE_KEY, type GraphEdge, type GraphNode, type SummaryReading, type TypeDescriptions } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { assembleResults } from '../assistant/tool-answer.js';
import type { StarterRead } from '../assistant/starter-read.js';
import { degreeResult } from '../testing/assistant-rig.js';
import { assembleText } from './assemble.js';
import { dataOf, holdsName, withheldNamesOf, withoutPassagesNaming } from './withheld-names.js';

describe('the names of hidden types in a draft', () => {
  it.each([
    ['A gadget is linked.', 'Gadget'],
    ['Two GADGETS are linked.', 'gadget'],
    ['It has one gadget-box.', 'GadgetBox'],
    ['The gadget boxes are shown.', 'GadgetBox'],
    ['One link is kept in the record.', 'KEPT_IN'],
    ['The KEPT_IN relationship.', 'KEPT_IN'],
    ['Three companies are listed.', 'Company'],
    ['One company is listed.', 'Companies'],
    ['Two statuses are shown.', 'Status'],
    ['Three people are linked.', 'Person'],
    ['One person is linked.', 'People'],
    ['Two child records are listed for the children.', 'Child'],
    ['Both analyses agree.', 'Analysis'],
    ['One box is shown.', 'Boxes'],
    ['One analysis is shown.', 'Analyses'],
    ['One movie is shown.', 'Movies'],
    ['One status is shown.', 'Statuses'],
  ])('finds the name in %j', (text, name) => {
    expect(holdsName(text, [name])).toBe(true);
  });

  it.each([
    ['A gadgetry note.', 'gadget'],
    ['A megagadget.', 'gadget'],
    ['It is kept here, in a box.', 'KEPT_IN'],
    ['A box of the gadget.', 'GadgetBox'],
  ])('leaves %j, which holds no whole word or phrase of the name', (text, name) => {
    expect(holdsName(text, [name])).toBe(false);
  });

  it('takes a name with a sign in it as written', () => {
    expect(holdsName('The a+b record.', ['a+b'])).toBe(true);
    expect(holdsName('The aab record.', ['a+b'])).toBe(false);
  });

  it('withholds only the names that are in none of the texts the person wrote or the model was given', () => {
    expect(withheldNamesOf(['Gadget', 'Gizmo'], ['Which gadgets are there?', 'n1 | "widget"'])).toEqual(['Gizmo']);
    expect(withheldNamesOf(['Gadget'], ['a gadget'])).toBeUndefined();
    expect(withheldNamesOf(undefined, ['text'])).toBeUndefined();
    expect(holdsName('A gadget.', undefined)).toBe(false);
  });
});

describe('the passages of a text about something hidden', () => {
  const text = '# Shapes of gizmos\n\nStructures, not findings.\n\n- Fan-in: many sources, one receiver.\n- Shared gizmo: several share one,\n  by its serial.\n- Cycle: a value returns.';

  it('are left out whole: a heading, a list item with the lines that continue it, a paragraph; every other line stays', () => {
    expect(withoutPassagesNaming(text, ['gizmo'])).toBe('\nStructures, not findings.\n\n- Fan-in: many sources, one receiver.\n- Cycle: a value returns.');
    expect(withoutPassagesNaming(text, ['serial'])).not.toContain('Shared gizmo');
    expect(withoutPassagesNaming('One receiver of\nmany gizmos.\n\nKept.', ['gizmo'])).toBe('\nKept.');
  });

  it('are all kept with nothing hidden, or with a name none of them holds', () => {
    expect(withoutPassagesNaming(text, undefined)).toBe(text);
    expect(withoutPassagesNaming(text, [])).toBe(text);
    expect(withoutPassagesNaming(text, ['widget'])).toBe(text);
  });
});

describe('the data a person sees in the text sent', () => {
  it('is the ids, titles, property names and property values of the elements, and no word the product writes around them', () => {
    const keys = new Map([['n1', { kind: 'entity' as const, ref: { sourceId: 'demo', entityType: 'item', stableId: 'A-1' } }]]);
    const sentValues = new Map([
      ['n1', [{ key: SENSITIVE_TITLE_KEY, text: 'First item', masked: false }, { key: 'colour', text: 'red', masked: false }, { key: 'degree', text: '3', masked: false }]],
      ['gone', [{ key: 'colour', text: 'blue', masked: false }]],
    ]);
    expect(dataOf({ keys, sentValues, scored: new Set(['n1\u0000degree']) })).toEqual(['A-1', 'First item', 'colour', 'red']);
    expect(dataOf({ keys, sentValues })).toContain('degree');
  });
});

describe('a name the data of a reading holds beside its values', () => {
  const ref = (stableId: string) => ({ sourceId: 'demo', entityType: 'item', stableId });
  const held: GraphNode = { ref: ref('A-1'), display: { title: 'First item', type: 'Depot holder' }, properties: [{ key: 'gadget', value: undefined, dataClass: 'text', masked: false }], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } };
  const link: GraphEdge = {
    ref: { sourceId: 'demo', type: 'USES', from: 'item', to: 'item', stableId: 'L-1' },
    from: ref('A-1'),
    to: ref('gizmo'),
    type: 'USES_LEDGER',
    direction: 'from-to',
    semantics: 'derived',
    derivation: { ruleId: 'shared-widget', ruleVersion: 1, supportingEdgeRefs: [] },
    properties: [],
    evidenceRefs: [],
    qualityFlags: [],
  };
  const reading: SummaryReading = { nodes: [held], edges: [link], unresolved: 0, omitted: false, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 };

  it.each([
    ['the id of an end that was not read', 'gizmo'],
    ['a property with no value', 'gadget'],
    ['the rule of a derived relationship', 'widget'],
    ['the type of an element', 'depot'],
    ['the type of a relationship', 'ledger'],
  ])('is kept as a name nothing declares is: %s', (_name, hidden) => {
    expect(withheldNamesOf([hidden], dataOf(assembleText(reading)))).toBeUndefined();
    expect(withheldNamesOf(['unheld'], dataOf(assembleText(reading)))).toEqual(['unheld']);
  });

  const listed = (values: GraphNode): StarterRead => ({ kind: 'elements', listed: new Map([['', { element: values.ref, type: values.display.type, title: values.display.title, node: values }]]), notRead: [], partial: false, unlisted: 0 });

  it('is kept when it comes with a later read of an element already held', () => {
    const plain: GraphNode = { ...held, properties: [] };
    const { assembled } = assembleResults([{ tool: 'get', starter: listed(plain) }, { tool: 'get', starter: listed(held) }]);
    expect(withheldNamesOf(['gadget'], dataOf(assembled))).toBeUndefined();
    expect(withheldNamesOf(['unheld'], dataOf(assembled))).toEqual(['unheld']);
  });

  it('is kept when it is a type a degree preview counts by', () => {
    const { assembled } = assembleResults([{ tool: 'degree', result: degreeResult() }], undefined, new Map([['widget', 'Ledger account']]));
    expect(withheldNamesOf(['ledger'], dataOf(assembled))).toBeUndefined();
    expect(withheldNamesOf(['unheld'], dataOf(assembled))).toEqual(['unheld']);
  });

  const catalog: TypeDescriptions = {
    entityTypes: [
      { type: 'item', label: 'Item', displayName: 'Warehouse', description: 'Kept in a strongroom.', propertyDisplay: { gadget: { label: 'Berth', unit: 'pallets' }, unread: { label: 'Silo' } } },
      { type: 'depot', label: 'Cellar', displayName: 'Hangar', propertyDisplay: { height: { unit: 'fathoms' } } },
    ],
    relationshipTypes: [{ type: 'MOORED_AT', propertyDisplay: { since: { label: 'Anchorage', unit: 'tides' } } }],
  };
  const seen = () => dataOf(assembleText(reading), catalog);

  it.each(['warehouse', 'berth', 'pallet', 'silo', 'hangar', 'fathom', 'moored at', 'anchorage', 'tide'])('is kept when the catalog of the person shows it, whether or not an element of the type was read: %s', (hidden) => {
    expect(withheldNamesOf([hidden], seen())).toBeUndefined();
    expect(withheldNamesOf([hidden], dataOf(assembleText(reading)))).toEqual([hidden]);
  });

  it.each(['vault', 'strongroom', 'cellar', 'unread', 'since'])('is not kept when the catalog shows it as no display name, property label or unit: %s', (hidden) => {
    expect(withheldNamesOf([hidden], seen())).toEqual([hidden]);
  });
});
