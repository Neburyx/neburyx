import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { loadGraph } from '../workspace/context-menu-kit.js';
import { entity, inspectorRig, select } from './inspector-kit.js';
import { openTab, stored } from './relationship-kit.js';

describe('the Relationships tab: a link to an element the read did not name', () => {
  it('says "Not available" for its end, never "No reference", and a cut title ends in "…" with its label', async () => {
    const nameless = entity('n2', [], { display: { title: '', type: entity('n2').display.type } });
    const cutEnd = entity('n3', [], { display: { title: 'Dear claims', type: entity('n3').display.type, truncated: { limit: 1024 } } });
    const rig = inspectorRig({ nodes: [entity('n1'), nameless, cutEnd] });
    loadGraph(rig.state, [entity('n1'), nameless, cutEnd], [stored('r1', 'n1', 'n2'), stored('r2', 'n1', 'n3')]);
    select(rig.state, 'n1');
    await openTab();
    const text = screen.getByRole('tabpanel').textContent ?? '';
    expect(text).toContain('Not available');
    expect(text).not.toContain('No reference');
    expect(text).toContain('Dear claims…');
    expect(text).toContain('Title cut at 1,024 bytes');
  });
});
