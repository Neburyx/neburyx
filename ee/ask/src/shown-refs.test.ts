import { describe, expect, it } from 'vitest';
import { withShownKeys } from './shown-refs.js';

const node = (entityType: string, id: string): string => JSON.stringify(['node', 'demo', entityType, id]);
const hidden = { entityTypes: ['sprocket'], relationshipTypes: [], names: ['sprocket'], shown: { entityTypes: ['widget'], relationshipTypes: ['JOINS'], derivedRules: [] } };

describe('the keys of a request from a person a type is hidden from', () => {
  const body = { sourceId: 'demo', viewElementKeys: [node('widget', 'W-1'), node('sprocket', 'S-1'), 'not a key'], selectionKeys: [node('sprocket', 'S-1'), node('widget', 'W-1')] };

  it('takes the hidden elements out of the view and the selection, and keeps a key that does not read, so that the request is still refused', () => {
    expect(withShownKeys(body, hidden)).toEqual({ sourceId: 'demo', viewElementKeys: [node('widget', 'W-1'), 'not a key'], selectionKeys: [node('widget', 'W-1')] });
  });

  it('keeps a repeated key twice, so that a view that repeats one is refused as before', () => {
    expect(withShownKeys({ sourceId: 'demo', viewElementKeys: [node('widget', 'W-1'), node('widget', 'W-1')] }, hidden).viewElementKeys).toHaveLength(2);
  });

  it('is the request as sent when nothing is hidden, and gains no member it did not have', () => {
    expect(withShownKeys(body, undefined)).toBe(body);
    expect(withShownKeys({ sourceId: 'demo' }, hidden)).toEqual({ sourceId: 'demo' });
  });
});
