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

  it('is let go when a held investigation is brought back, which is not a reset', () => {
    const presentation = store();
    const snapshot = presentation.snapshot();
    presentation.openScreening('11111111-1111-4111-8111-111111111111');
    presentation.restore(snapshot);
    expect(presentation.view.getState().screeningId).toBeUndefined();
  });
});
