import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { UnreferencedHit } from '@neburyx/contracts';
import { UnreferencedRow } from './unreferenced-row.js';

const hit = (overrides: Partial<UnreferencedHit>): UnreferencedHit => ({ entityType: 'kind-a', title: 'Some title', properties: [], reason: 'stable-id-over-bound', ...overrides }) as UnreferencedHit;
const draw = (value: UnreferencedHit) => render(<ul><UnreferencedRow hit={value} typeName="Kind A" className="search-hit" /></ul>);

describe('a hit whose ID is over the cap', () => {
  it('draws the type and the "No reference" chip only, with no title, even when one is present', () => {
    draw(hit({ title: 'A title that holds part of the ID' }));
    const item = screen.getByRole('listitem');
    expect(within(item).getByText('Kind A')).toBeTruthy();
    expect(within(item).getByText('No reference')).toBeTruthy();
    expect(item.textContent).not.toContain('A title that holds part of the ID');
    expect(item.getAttribute('aria-label')).not.toContain('A title');
    expect(item.querySelector('strong')).toBeNull();
  });

  it('draws no title chip either when the title was cut', () => {
    draw(hit({ title: 'Cut title', titleTruncated: { limit: 1024 } }));
    expect(screen.queryByText(/Title cut/)).toBeNull();
  });

  it('keeps the title of a hit with no stable ID', () => {
    draw(hit({ reason: 'no-stable-id' as never, title: 'Lamp' }));
    expect(screen.getByText('Lamp')).toBeTruthy();
  });
});
