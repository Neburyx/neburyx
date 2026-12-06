import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { chooseCompare, compareRig, dock, entity, property, select } from './compare-kit.js';

afterEach(cleanup);

describe('a left-out value in the comparison (FR-8 cell I)', () => {
  it('shows only the chip "Left out · not compared", never "same", "different" or "empty", and the row cannot be compared', async () => {
    const left = (id: string) => entity(id, [{ ...property('holder', undefined), truncated: { limit: 2048 } }]);
    const rig = compareRig({ nodes: [left('n1'), left('n2')] });
    select(rig.state, 'n1', 'n2');
    await chooseCompare();
    const panel = dock();
    expect(panel).not.toBeNull();
    const text = (panel?.textContent ?? '').toLowerCase();
    expect(screen.getAllByText('Left out · not compared')).toHaveLength(2);
    expect(text).toContain('cannot compare');
    for (const word of ['same', 'different', 'differs', 'empty']) expect(text).not.toContain(word);
    rig.unbind();
  });
});
