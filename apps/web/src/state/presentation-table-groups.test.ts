import { describe, expect, it } from 'vitest';
import { createPresentationStore } from './presentation-state.js';

const store = () => createPresentationStore({ isNode: () => true, isElement: () => true });
const TYPE = { by: 'type', name: 'Type' } as const;

describe('the table grouping of the presentation state', () => {
  it('holds a grouping for each tab apart, every group expanded, and leaves the rest of the state as it was', () => {
    const presentation = store();
    const before = presentation.view.getState();
    presentation.setTableGrouping('entities', TYPE);
    expect(presentation.view.getState().tableGrouping.entities).toEqual({ grouping: TYPE, folded: new Set(), opened: new Set() });
    expect(presentation.view.getState().tableGrouping.relationships).toBeUndefined();
    expect({ ...presentation.view.getState(), tableGrouping: before.tableGrouping }).toEqual(before);
  });

  it('keeps the folds while the same grouping holds, and drops them with it or for another', () => {
    const presentation = store();
    presentation.setTableGrouping('entities', TYPE);
    presentation.setTableGroupFolded('entities', 'group:value:type:a', true);
    presentation.setTableGrouping('entities', { by: 'type', name: 'Type' });
    expect(presentation.view.getState().tableGrouping.entities?.folded).toEqual(new Set(['group:value:type:a']));
    presentation.setTableGroupFolded('entities', 'group:value:type:a', false);
    presentation.setTableGroupFolded('entities', 'group:value:type:b', true);
    presentation.setTableGrouping('entities', { by: 'property', column: 'property:status', name: 'status' });
    expect(presentation.view.getState().tableGrouping.entities?.folded).toEqual(new Set());
    presentation.setTableGroupFolded('entities', 'group:value:text:x', true);
    presentation.setTableGrouping('entities', undefined);
    presentation.setTableGrouping('entities', { by: 'property', column: 'property:status', name: 'status' });
    expect(presentation.view.getState().tableGrouping.entities?.folded).toEqual(new Set());
  });

  it('remembers a group opened for a selection until it is folded or unfolded again, by anyone', () => {
    const presentation = store();
    presentation.setTableGrouping('entities', TYPE);
    presentation.setTableGroupFolded('entities', 'group:value:type:a', true);
    presentation.setTableGroupFolded('entities', 'group:value:type:a', false, true);
    expect(presentation.view.getState().tableGrouping.entities?.opened).toEqual(new Set(['group:value:type:a']));
    expect(presentation.view.getState().tableGrouping.entities?.folded).toEqual(new Set());
    presentation.setTableGroupFolded('entities', 'group:value:type:a', false);
    expect(presentation.view.getState().tableGrouping.entities?.opened).toEqual(new Set());
  });

  it('folds nothing on a tab with no grouping', () => {
    const presentation = store();
    const before = presentation.view.getState();
    presentation.setTableGroupFolded('relationships', 'group:value:type:a', true);
    expect(presentation.view.getState()).toBe(before);
  });

  it('is not part of what is saved or set aside, and is dropped when another investigation or source takes the place', () => {
    const presentation = store();
    presentation.setTableGrouping('relationships', { by: 'type', name: 'Relationship' });
    const held = presentation.snapshot();
    expect(Object.keys(held)).not.toContain('tableGrouping');
    presentation.restore(held);
    expect(presentation.view.getState().tableGrouping).toEqual({ entities: undefined, relationships: undefined });
    presentation.setTableGrouping('entities', TYPE);
    presentation.reset();
    expect(presentation.view.getState().tableGrouping).toEqual({ entities: undefined, relationships: undefined });
  });
});
