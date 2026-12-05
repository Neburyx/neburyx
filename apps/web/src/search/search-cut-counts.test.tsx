import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { UnreferencedHit } from '@neburyx/contracts';
import { renderApp } from '../test-utils.js';
import { answerOf, hit, searchAt, searchKit } from './search-test-kit.js';

const main = () => screen.getByRole('main');
const overBound = (title: string): UnreferencedHit => ({ entityType: 'widget', title, properties: [], reason: 'stable-id-over-bound' });
const DROPPED = { 'not-mapped': 0, 'ambiguous-type': 0, 'no-stable-id': 0 };

describe('the group count of a result that holds hits with no reference', () => {
  it('is the number the server gave, never one the page worked out from the rows it holds', async () => {
    // the server counted 7 exact matches; the page holds one referenced hit and two over-bound ones, so a sum of rows would say 3
    const result = answerOf('demo', [hit('demo', 'W-1')], { exactUnreferenced: [overBound('Lamp'), overBound('Desk')], counts: { exact: { value: 7, quality: 'lowerBound', scope: 'search:exact' } }, dropped: DROPPED });
    renderApp(searchAt('demo', 'needle'), searchKit(['demo'], async () => ({ ok: true, value: result })).client);
    const heading = await within(main()).findByRole('heading', { level: 2, name: /\(/ });
    expect(heading.textContent).toContain('7');
    expect(heading.textContent).not.toContain('(3)');
    expect(heading.textContent).not.toContain('(2)');
  });
});
