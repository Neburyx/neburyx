import { entityViewKey, type AskIntent, type ExtensionRequest, type HiddenTypes } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { hiddenBeside } from '../testing/ask-folder.js';
import { holdElements, holdMessage, shownKeys, subjectSeen, toldValues } from './told.js';

// the intents and requests below are stand-ins that hold only what the rule of a told value reads, hence the casts
const INTENT = { kind: 'template', parameters: ['id', 'kind'], settings: { ref: { entityType: 'widget', stableId: '$id' }, neighborTypes: ['$kind'] } } as unknown as AskIntent;
const element = (entityType: string, stableId: string) => ({ ref: { sourceId: 'demo', entityType, stableId }, display: { title: `Title of ${stableId}` } });

const VIEW = { entityTypes: [{ type: 'widget' }, { type: 'gadget' }], relationshipTypes: [{ type: 'LINKS' }], derivedRules: ['shares-shape'] };
const request = (hidden?: HiddenTypes): ExtensionRequest => ({ hiddenTypes: () => hidden, typeDescriptions: () => VIEW }) as unknown as ExtensionRequest;
const holding = (hidden?: HiddenTypes): ExtensionRequest => {
  const made = request(hidden);
  holdMessage(made, 'Who shares a device with A-9?');
  holdElements(made, { nodes: [element('widget', 'A-1'), element('gadget', 'gad-1')] });
  return made;
};

describe('the values a line about a read may tell', () => {
  it('tells a value that stands in the message, and one that is the element the person holds', () => {
    expect(toldValues(holding(), 'demo', INTENT, { id: 'A-9' })).toEqual({ id: 'A-9' });
    expect(toldValues(holding(), 'demo', INTENT, { id: 'A-1' })).toEqual({ id: 'A-1' });
  });

  it('leaves out a made-up value, the title of an element, and the id of an element of another type', () => {
    for (const id of ['Gadget', 'Title of A-1', 'gad-1']) expect(toldValues(holding(), 'demo', INTENT, { id })).toEqual({});
  });

  it('leaves out an element whose type has been hidden from the person', () => {
    const hidden = hiddenBeside({ entityTypes: ['gadget'], relationshipTypes: [], names: ['gadget'] });
    expect(toldValues(holding(), 'demo', undefined, { id: 'gad-1' })).toEqual({ id: 'gad-1' });
    expect(toldValues(holding(hidden), 'demo', undefined, { id: 'gad-1' })).toEqual({});
  });

  it('tells nothing to a request that holds nothing, and keeps the key of a saved pattern', () => {
    expect(toldValues(request(), 'demo', INTENT, { pattern: 'p-1', id: 'A-1' })).toEqual({ pattern: 'p-1' });
  });

  it('holds an input a question type declares under that name to the rule of every other input', () => {
    const own = { kind: 'template', parameters: ['id', 'pattern'], settings: { ref: { entityType: 'widget', stableId: '$id' }, text: '$pattern' } } as unknown as AskIntent;
    expect(toldValues(holding(), 'demo', own, { id: 'A-1', pattern: 'MARKED-NAME' })).toEqual({ id: 'A-1' });
    expect(subjectSeen(holding(), 'demo', own, { id: 'A-1', pattern: 'MARKED-NAME' })).toBe(false);
  });

  const TYPED = { kind: 'template', parameters: ['id', 'kind', 'via', 'rule'], settings: { ref: { entityType: 'widget', stableId: '$id' }, neighborTypes: ['$kind'], relTypes: ['$via'], ruleId: '$rule' } } as unknown as AskIntent;

  it('tells the name of a type or of a derived rule the view declares, written in the message or not', () => {
    const named = { kind: 'gadget', via: 'LINKS', rule: 'shares-shape' };
    expect(toldValues(holding(), 'demo', TYPED, named)).toEqual(named);
  });

  it.each([
    ['one nothing declares', { kind: 'gizmo', via: 'OWNS', rule: 'no-such-rule' }],
    ['another spelling of one', { kind: 'Gadget', via: 'links', rule: 'Shares-Shape' }],
    ['a name of another kind', { kind: 'LINKS', via: 'shares-shape', rule: 'widget' }],
  ])('tells no name of a type or of a rule for %s', (_name, named) => {
    expect(toldValues(holding(), 'demo', TYPED, named)).toEqual({});
  });

  it('lets a read be confirmed only when its whole subject can be told', () => {
    expect(subjectSeen(holding(), 'demo', INTENT, { id: 'A-1', kind: 'gadget' })).toBe(true);
    expect(subjectSeen(holding(), 'demo', INTENT, { id: 'A-1', kind: 'gizmo' })).toBe(false);
    expect(subjectSeen(holding(), 'demo', INTENT, { id: 'Gadget' })).toBe(false);
    expect(subjectSeen(holding(), 'demo', undefined, { from: 'A-1', to: 'made-up' })).toBe(false);
    expect(subjectSeen(holding(), 'demo', undefined, { pattern: 'p-1' })).toBe(true);
  });
});

describe('the keys of a view that holds what the person no longer sees', () => {
  const hidden = hiddenBeside({ entityTypes: ['gadget'], relationshipTypes: ['MADE_FROM'], names: ['gadget'] });
  const seen: HiddenTypes = { ...hidden, shown: { entityTypes: ['widget'], relationshipTypes: ['LINKS'], derivedRules: ['shares-shape'] } };
  const node = (entityType: string, stableId: string) => entityViewKey({ sourceId: 'demo', entityType, stableId });
  const stored = (type: string) => JSON.stringify(['edge', 'demo', 'stored', type, 'W-1', 'W-2', 'R-1']);
  const aggregate = (type: string, to = 'widget') => JSON.stringify(['edge', 'demo', 'aggregate', type, node('widget', 'W-1'), node(to, 'W-2')]);
  const derived = (rule: string, to = 'widget') => JSON.stringify(['edge', 'demo', 'derived', rule, node('widget', 'W-1'), node(to, 'W-2')]);
  const kept = (...keys: string[]) => shownKeys(request(seen), 'demo', keys);

  it('leaves out a record of a hidden type', () => {
    expect(kept(node('widget', 'W-1'), node('gadget', 'GT-1'))).toEqual([node('widget', 'W-1')]);
  });

  it('leaves out a relationship of a hidden type', () => {
    expect(kept(stored('LINKS'), stored('MADE_FROM'))).toEqual([stored('LINKS')]);
  });

  it('leaves out an aggregate of a hidden relationship type', () => {
    expect(kept(aggregate('LINKS'), aggregate('MADE_FROM'))).toEqual([aggregate('LINKS')]);
  });

  it('leaves out a derived link of a rule the view does not declare', () => {
    expect(kept(derived('shares-shape'), derived('gadget-sharers'))).toEqual([derived('shares-shape')]);
  });

  it('leaves out an aggregate or a derived link that ends at a hidden type, whatever its own type', () => {
    expect(kept(aggregate('LINKS', 'gadget'), derived('shares-shape', 'gadget'))).toEqual([]);
  });

  it('keeps every key for a person nothing is hidden from, and keeps one it cannot read, which is then refused', () => {
    expect(shownKeys(request(), 'demo', [node('gadget', 'GT-1')])).toEqual([node('gadget', 'GT-1')]);
    expect(kept('not a key', node('widget', 'W-1'))).toEqual(['not a key', node('widget', 'W-1')]);
  });
});
