import { describe, expect, it } from 'vitest';
import { entriesText, notComparedPhrase, reasonPhrase } from './copy.js';
import { match } from './screening-fixtures.js';

const withReason = (code: string, kind: 'name' | 'identifier') => ({ ...match('l', 'v1', 'e1', 'the server text', kind), reasons: [{ code }] });

describe('the words of the Screening panel', () => {
  it('draws the frame phrase for each reason code the library gives, and the server text for a code it does not know', () => {
    expect(reasonPhrase(withReason('exact', 'name'))).toBe('Same name');
    expect(reasonPhrase(withReason('exact', 'identifier'))).toBe('Identifier of the same kind and value');
    expect(reasonPhrase(withReason('token-order', 'name'))).toBe('Same words in another order');
    expect(reasonPhrase(withReason('edit-distance', 'name'))).toBe('Name differs by one or two characters');
    expect(reasonPhrase(withReason('edit-distance', 'identifier'))).toBe('the server text');
    expect(reasonPhrase(withReason('another-code', 'name'))).toBe('the server text');
    expect(reasonPhrase({ ...withReason('exact', 'name'), reasons: [{ code: 'exact' }, { code: 'edit-distance' }] })).toBe('the server text');
  });

  it('draws every label of a list entry count, so a wider contract needs no change here', () => {
    expect(entriesText(1204, 'exact')).toBe('1,204 entries · exact');
    expect(entriesText(1200, 'estimated')).toBe('~1,200 entries · estimated');
    expect(entriesText(1200, 'lowerBound')).toBe('≥ 1,200 entries · lower bound');
    expect(entriesText(0, 'unknown')).toBe('number of entries not known');
  });

  it('says the phrase of a spent comparison limit as the frame draws it', () => {
    expect(notComparedPhrase('budget-spent', 3)).toBe('3 values, comparison limit spent');
    expect(notComparedPhrase('budget-spent', 1)).toBe('1 value, comparison limit spent');
  });
});
