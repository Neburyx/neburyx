import type { AskIntent, ExtensionRequest, HiddenTypes } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { hiddenBeside } from '../testing/ask-folder.js';
import { holdElements, holdMessage, subjectSeen, toldValues } from './told.js';

const INTENT = { kind: 'template', parameters: ['id', 'kind'], settings: { ref: { entityType: 'widget', stableId: '$id' }, neighborTypes: ['$kind'] } } as unknown as AskIntent;
const element = (entityType: string, stableId: string) => ({ ref: { sourceId: 'demo', entityType, stableId }, display: { title: `Title of ${stableId}` } });

const request = (hidden?: HiddenTypes): ExtensionRequest => ({ hiddenTypes: () => hidden }) as unknown as ExtensionRequest;
const holding = (hidden?: HiddenTypes): ExtensionRequest => {
  const made = request(hidden);
  holdMessage(made, 'Who shares a device with A-9?');
  holdElements(made, { nodes: [element('widget', 'A-1'), element('gadget', 'gad-1')] });
  return made;
};

describe('the values a line about a read may tell', () => {
  it('tells a value that stands in the message, and one that is the element the person holds', () => {
    expect(toldValues(holding(), INTENT, { id: 'A-9' })).toEqual({ id: 'A-9' });
    expect(toldValues(holding(), INTENT, { id: 'A-1' })).toEqual({ id: 'A-1' });
  });

  it('leaves out a made-up value, the title of an element, and the id of an element of another type', () => {
    for (const id of ['Gadget', 'Title of A-1', 'gad-1']) expect(toldValues(holding(), INTENT, { id })).toEqual({});
  });

  it('leaves out an element whose type has been hidden from the person', () => {
    const hidden = hiddenBeside({ entityTypes: ['gadget'], relationshipTypes: [], names: ['gadget'] });
    expect(toldValues(holding(), undefined, { id: 'gad-1' })).toEqual({ id: 'gad-1' });
    expect(toldValues(holding(hidden), undefined, { id: 'gad-1' })).toEqual({});
  });

  it('tells nothing to a request that holds nothing, and keeps the key of a saved pattern', () => {
    expect(toldValues(request(), INTENT, { pattern: 'p-1', id: 'A-1' })).toEqual({ pattern: 'p-1' });
  });

  it('holds an input a question type declares under that name to the rule of every other input', () => {
    const own = { kind: 'template', parameters: ['id', 'pattern'], settings: { ref: { entityType: 'widget', stableId: '$id' }, text: '$pattern' } } as unknown as AskIntent;
    expect(toldValues(holding(), own, { id: 'A-1', pattern: 'MARKED-NAME' })).toEqual({ id: 'A-1' });
    expect(subjectSeen(holding(), own, { id: 'A-1', pattern: 'MARKED-NAME' })).toBe(false);
  });

  it('lets a read be confirmed only when its whole subject can be told, the name of a type aside', () => {
    expect(subjectSeen(holding(), INTENT, { id: 'A-1', kind: 'gizmo' })).toBe(true);
    expect(subjectSeen(holding(), INTENT, { id: 'Gadget' })).toBe(false);
    expect(subjectSeen(holding(), INTENT, { kind: 'gizmo' })).toBe(false);
    expect(subjectSeen(holding(), undefined, { from: 'A-1', to: 'made-up' })).toBe(false);
    expect(subjectSeen(holding(), undefined, { pattern: 'p-1' })).toBe(true);
  });
});
