import { describe, expect, it } from 'vitest';
import { createPresentationStore } from './presentation-state.js';

const store = () => createPresentationStore({ isNode: () => true, isElement: () => true });

describe('the table sort of the presentation state', () => {
  it('holds a sort for each tab apart, and leaves the rest of the state as it was', () => {
    const presentation = store();
    const before = presentation.view.getState();
    presentation.setTableSort('entities', { column: 'entity', direction: 'ascending', name: 'Entity' });
    expect(presentation.view.getState().tableSort).toEqual({ entities: { column: 'entity', direction: 'ascending', name: 'Entity' }, relationships: undefined });
    expect({ ...presentation.view.getState(), tableSort: before.tableSort }).toEqual(before);
  });

  it('is not part of what is saved or set aside, and is dropped when another investigation or source takes the place', () => {
    const presentation = store();
    presentation.setTableSort('relationships', { column: 'type', direction: 'descending', name: 'Type' });
    const held = presentation.snapshot();
    expect(Object.keys(held)).not.toContain('tableSort');
    presentation.restore(held);
    expect(presentation.view.getState().tableSort).toEqual({ entities: undefined, relationships: undefined });
    presentation.setTableSort('entities', { column: 'entity', direction: 'ascending', name: 'Entity' });
    presentation.reset();
    expect(presentation.view.getState().tableSort).toEqual({ entities: undefined, relationships: undefined });
  });
});
