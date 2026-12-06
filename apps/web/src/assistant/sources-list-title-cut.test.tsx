import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { CitationEntry } from '../summary/summary-model.js';
import type { RowState } from './row-state.js';
import { SourcesList } from './sources-list.js';

afterEach(cleanup);

const WORDS = 'Title cut at 1,024 bytes. Only the start of this title was read. The canvas shows the start only.';
const entry = (number: number, over: Partial<CitationEntry> = {}): CitationEntry => ({ key: `n${number}`, number, kind: 'entity', graphKey: `k${number}`, label: `Item ${number}`, ...over });
const show = (entries: readonly CitationEntry[], rowStateOf?: (entry: CitationEntry) => RowState | undefined) =>
  render(<SourcesList entries={entries} labelOf={(e) => e.label ?? ''} statusOf={() => 'Select on graph'} isSelectable={() => true} rowStateOf={rowStateOf} onPress={() => undefined} focusRequest={undefined} onFocusHandled={() => undefined} />);

describe('the source rows of a list whose row carries a state, as on the page', () => {
  it('adds the title-cut words to the hover and the accessible name after the state, and only on the row whose title was cut', () => {
    show([entry(1, { titleCut: { limit: 1024 } }), entry(2)], () => ({ kind: 'highlighted', text: 'Highlighted in the graph window' }));
    const cut = screen.getByRole('button', { name: /^Sources: 1,/ });
    expect(cut.getAttribute('title')).toBe(`Highlighted in the graph window\n${WORDS}`);
    expect(cut.getAttribute('aria-label')).toContain(`Highlighted in the graph window. ${WORDS}`);
    const whole = screen.getByRole('button', { name: /^Sources: 2,/ });
    expect(whole.getAttribute('title')).toBe('Highlighted in the graph window');
    expect(whole.getAttribute('aria-label')).not.toContain('Title cut');
  });

  it('shows no chip and no line for a row without a cut title', () => {
    show([entry(1)], () => ({ kind: 'idle', text: 'Select on graph' }));
    expect(screen.queryByText(/Title cut at/)).toBeNull();
    expect(screen.queryByText(/Counts and labels in this answer/)).toBeNull();
  });
});
