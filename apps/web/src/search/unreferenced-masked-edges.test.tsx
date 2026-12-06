import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { UnreferencedHit } from '@neburyx/contracts';
import { UnreferencedRow } from './unreferenced-row.js';

const property = (key: string, masked: boolean): UnreferencedHit['properties'][number] => ({ key, value: masked ? '••••••' : 'plain', dataClass: 'text', masked, ...(masked ? { maskedBy: 'request' as const } : {}) });
const hit = (overrides: Partial<UnreferencedHit>): UnreferencedHit => ({ entityType: 'kind-a', title: 'Some title', properties: [], reason: 'stable-id-over-bound', ...overrides }) as UnreferencedHit;
const draw = (value: UnreferencedHit) => render(<ul><UnreferencedRow hit={value} typeName="Kind A" className="search-hit" /></ul>);
const item = () => screen.getByRole('listitem');

describe('the edges of the rule that tells a masked hit from a hit over the ID cap', () => {
  it('reads "Not available", never "No reference", for a hit over the cap with an empty title', () => {
    draw(hit({ title: '' }));
    expect(within(item()).getByText('Not available')).toBeTruthy();
    expect(screen.queryByText('No reference')).toBeNull();
  });

  it('draws its title as given, with no "No reference" chip and no reason line, for a hit over the cap whose shown properties are all masked', () => {
    draw(hit({ title: 'J••• S•••', properties: [property('name', true), property('email', true)] }));
    expect(within(item()).getByText('J••• S•••')).toBeTruthy();
    expect(screen.queryByText('No reference')).toBeNull();
    expect(item().querySelector('.search-hit-context')).toBeNull();
  });

  it('reads "No reference" with its sentence for a hit over the cap with one unmasked property and a title', () => {
    draw(hit({ title: 'Some title', properties: [property('name', true), property('region', false)] }));
    expect(within(item()).getByText('No reference')).toBeTruthy();
    expect(item().getAttribute('aria-label')).toContain('No reference');
    expect(item().querySelector('strong')).toBeNull();
    expect(item().textContent).not.toContain('Some title');
  });

  it('reads "No reference" for a hit over the cap with a title and no properties', () => {
    draw(hit({ title: 'Some title', properties: [] }));
    expect(within(item()).getByText('No reference')).toBeTruthy();
  });

  it.each([
    ['an empty title', hit({ reason: 'no-stable-id', title: '' })],
    ['all properties masked', hit({ reason: 'no-stable-id', title: 'Lamp', properties: [property('name', true)] })],
  ])('is not drawn as masked by the rule for a hit with no stable ID and %s, and keeps its reason line', (_name, value) => {
    draw(value);
    expect(screen.queryByText('No reference')).toBeNull();
    expect(item().querySelector('.search-hit-context')).not.toBeNull();
  });
});

describe('a hit the gate flagged, read from the flag and not from the rule', () => {
  it('draws the masked state for the flag alone: a title as given, no chip, no reason line', () => {
    draw(hit({ title: 'J••• S•••', properties: [property('region', false)], masked: true }));
    expect(within(item()).getByText('J••• S•••')).toBeTruthy();
    expect(screen.queryByText('No reference')).toBeNull();
    expect(item().querySelector('.search-hit-context')).toBeNull();
  });

  it('reads "Not available" for a flagged hit with an empty title', () => {
    draw(hit({ title: '', masked: true }));
    expect(within(item()).getByText('Not available')).toBeTruthy();
  });

  it.each([
    ['an empty title', hit({ title: '', masked: false })],
    ['all properties masked', hit({ title: 'x', properties: [property('name', true)], masked: false })],
    ['one unmasked property', hit({ title: 'x', properties: [property('name', true), property('region', false)], masked: false })],
    ['no properties', hit({ title: 'x', properties: [], masked: false })],
  ])('reads "No reference" for an unflagged hit over the cap with %s: the flag wins over the rule', (_name, value) => {
    draw(value);
    expect(within(item()).getByText('No reference')).toBeTruthy();
    expect(item().querySelector('strong')).toBeNull();
  });

  it('keeps the reason line of a hit with no stable ID whatever its flag', () => {
    draw(hit({ reason: 'no-stable-id', title: 'Lamp', masked: true }));
    expect(screen.queryByText('No reference')).toBeNull();
    expect(item().querySelector('.search-hit-context')).not.toBeNull();
  });
});
