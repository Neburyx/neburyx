import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { GraphProperty } from '@neburyx/contracts';
import { entity, inInspector, inspectorRig, property, select } from './inspector-kit.js';

const cut = (key: string, value: unknown): GraphProperty => ({ ...property(key, value, 'text', false), truncated: { limit: 1024 } });

describe('the order of a cut property and the copy line in the Properties tab', () => {
  it('puts the copy buttons and the line about copying after the rows, and marks a cut row for the stacked layout', () => {
    const rig = inspectorRig({ nodes: [entity('n1', [property('holder', 'Jordan'), cut('note', 'Dear claims team')])] });
    select(rig.state, 'n1');
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    const tab = document.querySelector('.inspector-properties');
    const children = [...(tab?.children ?? [])];
    const at = (name: string): number => children.findIndex((child) => child.classList.contains(name));
    const rows = at('inspector-rows');
    expect(rows).toBeGreaterThanOrEqual(0);
    expect(at('inspector-copy-all')).toBeGreaterThan(rows);
    expect(at('cut-line')).toBeGreaterThan(at('inspector-copy-all'));
    const plain = [...document.querySelectorAll('.inspector-row')].find((row) => row.querySelector('dt')?.textContent === 'holder');
    const marked = [...document.querySelectorAll('.inspector-row')].find((row) => row.querySelector('dt')?.textContent === 'note');
    expect(plain?.classList.contains('inspector-row-cut')).toBe(false);
    expect(marked?.classList.contains('inspector-row-cut')).toBe(true);
  });
});

describe('the header of a node whose title was cut', () => {
  it('draws the chip on its own row and the line about the canvas in a separate paragraph before the ID', () => {
    const titled = { ...entity('n1'), display: { title: 'A long claim title', type: 'kind-a', truncated: { limit: 1024 } } };
    const rig = inspectorRig({ nodes: [titled] });
    select(rig.state, 'n1');
    const chipRow = inInspector().getByText('Title cut at 1,024 bytes').parentElement;
    expect(chipRow?.className).toBe('inspector-cut-chip-row');
    const line = inInspector().getByText('Only the start of this title was read. The canvas shows the start only.');
    expect(line.tagName).toBe('P');
    expect(line.nextElementSibling?.tagName).toBe('CODE');
  });
});
