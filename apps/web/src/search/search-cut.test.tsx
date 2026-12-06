import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { GraphNode, SourceProfile, UnreferencedHit } from '@neburyx/contracts';
import { UNREFERENCED_TEXT } from './copy.js';
import { summaryPartsOf } from './hit-summary.js';
import { ResultRow } from './result-row.js';
import { hit, profiled } from './search-test-kit.js';
import { UnreferencedRow } from './unreferenced-row.js';

afterEach(cleanup);

const profile: SourceProfile = profiled('demo');
const base = profile.entityTypes[0];
if (base === undefined) throw new Error('no type');
const type: SourceProfile['entityTypes'][number] = { ...base, keyProperties: ['note'], stateProperty: null };
const withNote = (property: Partial<GraphNode['properties'][number]>): GraphNode => ({ ...hit('demo', 'W-1'), properties: [{ key: 'note', value: 'Dear claims team', dataClass: 'text', masked: false, ...property }] });
const row = (node: GraphNode, searched?: string) => render(<ul>{<ResultRow node={node} type={type} busy={false} {...(searched === undefined ? {} : { searched })} onOpen={() => undefined} />}</ul>);
const unreferenced = (overrides: Partial<UnreferencedHit>): UnreferencedHit => ({ entityType: 'widget', title: 'Lamp', properties: [], reason: 'no-stable-id', ...overrides });
const unrow = (hitValue: UnreferencedHit) => render(<ul><UnreferencedRow hit={hitValue} typeName="Widget" className="search-hit" /></ul>);

describe('a hit detail that was cut', () => {
  it('shows the kept start ending in "…" with the chip, and "Matched in the first 1,024 bytes" only when the searched text is in the kept start', () => {
    row(withNote({ truncated: { limit: 1024 } }), 'claims');
    const item = screen.getByRole('listitem');
    expect(item.textContent).toContain('Dear claims team…');
    expect(within(item).getByText('Cut at 1,024 bytes')).toBeTruthy();
    expect(within(item).getByText('Matched in the first 1,024 bytes')).toBeTruthy();
  });

  it('shows the chip without the matched line when the searched text is not in the kept start', () => {
    row(withNote({ truncated: { limit: 1024 } }), 'zebra');
    expect(screen.getByText('Cut at 1,024 bytes')).toBeTruthy();
    expect(screen.queryByText(/^Matched in the first/)).toBeNull();
  });

  it('shows a left-out detail in words, kept in the line', () => {
    row(withNote({ value: undefined, truncated: { limit: 2048 } }), 'claims');
    expect(screen.getByText('Left out · over 2,048 bytes')).toBeTruthy();
    expect(screen.queryByText(/^Matched in the first/)).toBeNull();
  });

  it('shows a masked detail as the mask with no label, and a whole one exactly as before', () => {
    row(withNote({ value: 'J••• L•••', masked: true, truncated: { limit: 1024 } }));
    expect(screen.getByRole('listitem').textContent).toContain('J••• L•••');
    expect(screen.queryByText(/^Cut at/)).toBeNull();
    cleanup();
    row(withNote({}));
    expect(screen.getByRole('listitem').querySelector('.search-hit-summary')?.textContent).toBe('Dear claims team');
    expect(screen.queryByText(/^Cut at/)).toBeNull();
  });

  it('keeps the parts in order, one per key property', () => {
    expect(summaryPartsOf(withNote({ truncated: { limit: 1024 } }), type)).toEqual([{ text: 'Dear claims team…', cut: { limit: 1024 } }]);
  });
});

describe('a hit with no usable ID', () => {
  it('says "No reference" and the sentence for an ID over the cap, with no ID and no control', () => {
    unrow(unreferenced({ reason: 'stable-id-over-bound' }));
    const item = screen.getByRole('listitem');
    expect(within(item).getByText('No reference')).toBeTruthy();
    expect(within(item).getByText('Its ID is longer than 400 bytes, so it has no reference. It cannot be opened, selected or cited.')).toBeTruthy();
    expect(item.textContent).not.toContain(UNREFERENCED_TEXT);
    expect(within(item).queryByRole('button')).toBeNull();
    expect(item.textContent).not.toContain('Open in graph');
  });

  it('keeps the wording of "no stable ID" and never says "No reference" for it', () => {
    unrow(unreferenced({}));
    const item = screen.getByRole('listitem');
    expect(within(item).getByText(UNREFERENCED_TEXT)).toBeTruthy();
    expect(item.textContent).not.toContain('No reference');
  });

  it('ends a cut title in "…" with "Title cut at 1,024 bytes"', () => {
    unrow(unreferenced({ title: 'Long title', titleTruncated: { limit: 1024 } }));
    expect(screen.getByText('Long title…')).toBeTruthy();
    expect(screen.getByText('Title cut at 1,024 bytes')).toBeTruthy();
  });

  it('shows a whole title exactly as before', () => {
    unrow(unreferenced({ title: 'Lamp' }));
    expect(screen.getByText('Lamp')).toBeTruthy();
    expect(screen.queryByText(/Title cut/)).toBeNull();
  });
});

describe('a hit the mask holds', () => {
  it('says "Not available" and never "No reference", with no sentence about the ID', () => {
    unrow(unreferenced({ reason: 'stable-id-over-bound', title: '' }));
    const item = screen.getByRole('listitem');
    expect(item.textContent).toContain('Not available');
    expect(item.textContent).not.toContain('No reference');
    expect(item.textContent).not.toContain('400 bytes');
  });

  it('is the same when everything the hit shows is masked', () => {
    unrow(unreferenced({ reason: 'stable-id-over-bound', title: 'J•••', properties: [{ key: 'note', value: 'J•••', dataClass: 'text', masked: true }] }));
    const item = screen.getByRole('listitem');
    expect(item.textContent).not.toContain('No reference');
    expect(item.textContent).not.toContain('Title cut');
  });
});
