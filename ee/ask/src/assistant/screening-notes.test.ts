import { SCREENING_LINE } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { screeningNotesOf } from './screening-notes.js';

describe('what a turn says of its screenings', () => {
  it('names the variant the store holds for a screening and leaves it out for one it does not', () => {
    const notes = screeningNotesOf(['a', 'b'], (id) => (id === 'a' ? 'nothing-compared' : undefined));
    expect(notes).toEqual({ screenings: [{ screeningId: 'a', line: SCREENING_LINE, variant: 'nothing-compared' }, { screeningId: 'b', line: SCREENING_LINE }] });
    expect(screeningNotesOf(['a'])).toEqual({ screenings: [{ screeningId: 'a', line: SCREENING_LINE }] });
    expect(screeningNotesOf([], () => 'nothing-compared')).toEqual({});
  });
});
