import { describe, expect, it } from 'vitest';
import { createPresentationStore } from './presentation-state.js';

const store = () => createPresentationStore({ isNode: () => true, isElement: () => true });

describe('the screening a panel shows', () => {
  it('is let go when the presentation is reset for another investigation, whether or not the panel is mounted', () => {
    const presentation = store();
    presentation.openScreening('11111111-1111-4111-8111-111111111111');
    presentation.reset();
    expect(presentation.view.getState().screeningId).toBeUndefined();
  });
});
