import { fireEvent, render, screen } from '@testing-library/react';
import { createRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { NarrowingCount, NoMatch, SearchRows } from './narrowing-controls.js';
import { columnOffNote, crossedDates, crossedNumbers, maskClearedNote, unreadableDate, unreadableNumber } from './narrowing-copy.js';

function Search({ initial = '' }: { readonly initial?: string }) {
  const [text, setText] = useState(initial);
  return <SearchRows text={text} onText={setText} />;
}

describe('the Search rows field', () => {
  it('offers no clear button while it is empty', () => {
    render(<Search />);
    expect(screen.getByRole('searchbox', { name: 'Search rows' }).getAttribute('placeholder')).toBe('Search rows');
    expect(screen.queryByRole('button', { name: 'Clear the search' })).toBeNull();
  });

  it('clears its text with "×" and keeps the focus in the field', () => {
    render(<Search initial="ac" />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear the search' }));
    const field = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search rows' });
    expect(field.value).toBe('');
    expect(document.activeElement).toBe(field);
  });
});

describe('the Search rows field given a ref', () => {
  it('lets Clear all put focus in it', () => {
    const field = createRef<HTMLInputElement>();
    render(<SearchRows text="" onText={() => undefined} fieldRef={field} />);
    field.current?.focus();
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search rows' }));
  });
});

describe('the matching-row count', () => {
  it('says how many of the loaded rows are listed, and Clear all clears', () => {
    const clear = vi.fn();
    render(<NarrowingCount listed={3} shown={1200} onClearAll={clear} />);
    expect(screen.getByText('3 of 1,200 loaded rows')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear all filters and search' }));
    expect(clear).toHaveBeenCalledOnce();
  });
});

describe('the no-match state', () => {
  it('says that no row matches, that the graph is unchanged, and offers Clear all', () => {
    const clear = vi.fn();
    render(<NoMatch onClearAll={clear} />);
    expect(screen.getByText('No rows match the search and filters.')).toBeTruthy();
    expect(screen.getByText('The graph is not changed by the search or the filters.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear all filters and search' }));
    expect(clear).toHaveBeenCalledOnce();
  });
});

describe('the notes of what was cleared', () => {
  it('words the mask note as drawn: one filter, several things, the search only', () => {
    expect(maskClearedNote(['holder_name'], false, false)).toBe('Masking is on, so the filter on holder_name was cleared.');
    expect(maskClearedNote(['a', 'b'], true, true)).toBe('Masking is on, so 2 filters, the search and the sort were cleared.');
    expect(maskClearedNote([], true, false)).toBe('Masking is on, so the search was cleared.');
    expect(maskClearedNote(['a', 'b'], false, false)).toBe('Masking is on, so 2 filters were cleared.');
    expect(maskClearedNote(['a'], true, false)).toBe('Masking is on, so the filter on a and the search were cleared.');
  });

  it('words the note for a filtered column turned off', () => {
    expect(columnOffNote('risk_flag')).toBe('risk_flag was turned off, so its filter was cleared.');
  });
});

describe('the words for a range that is not applied', () => {
  it('says what is wrong as drawn', () => {
    expect(crossedNumbers).toBe('Minimum is above Maximum. This filter is not applied.');
    expect(unreadableNumber('Minimum')).toBe('Minimum is not a number. This filter is not applied.');
    expect(unreadableDate('From')).toBe('From is not a date. Write it like 28 Oct 2026 00:00. This filter is not applied.');
    expect(crossedDates).toBe('From is after To. This filter is not applied.');
  });
});
