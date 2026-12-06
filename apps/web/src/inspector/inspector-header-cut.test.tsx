import { describe, expect, it } from 'vitest';
import { entity, inInspector, inspectorRig, select } from './inspector-kit.js';

describe('the inspector header of a node whose title was cut', () => {
  it('ends the title in "…" with "Title cut at 1,024 bytes" and the line about the canvas', () => {
    const cut = { ...entity('n1'), display: { title: 'A long claim title', type: 'kind-a', truncated: { limit: 1024 } } };
    const rig = inspectorRig({ nodes: [cut] });
    select(rig.state, 'n1');
    expect(inInspector().getByRole('heading', { level: 2 }).textContent).toBe('A long claim title…');
    expect(inInspector().getByText('Title cut at 1,024 bytes')).toBeTruthy();
    expect(inInspector().getByText('Only the start of this title was read. The canvas shows the start only.')).toBeTruthy();
  });

  it('shows a whole title with no chip', () => {
    const whole = { ...entity('n1'), display: { title: 'A claim', type: 'kind-a' } };
    const rig = inspectorRig({ nodes: [whole] });
    select(rig.state, 'n1');
    expect(inInspector().getByRole('heading', { level: 2 }).textContent).toBe('A claim');
    expect(inInspector().queryByText(/Title cut/)).toBeNull();
  });

  it('shows a masked title with no chip, no ellipsis and no cut line, since the gate gives a mask no cut fact', () => {
    const masked = { ...entity('n1'), display: { title: 'A••• B•••', type: 'kind-a' } };
    const rig = inspectorRig({ nodes: [masked] });
    select(rig.state, 'n1');
    expect(inInspector().getByRole('heading', { level: 2 }).textContent).toBe('A••• B•••');
    expect(inInspector().queryByText(/Title cut/)).toBeNull();
    expect(inInspector().queryByText(/Only the start of this title/)).toBeNull();
  });
});
