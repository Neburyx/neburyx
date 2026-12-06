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

describe('a left-out property and the copy row in the Properties tab', () => {
  const leftOut = { ...property('devices', null, 'list', false), truncated: { limit: 1024 } } as GraphProperty;

  it('says it is left out whole, offers Copy ID before Copy all, and says Copy all writes the marker in place of the value', () => {
    const rig = inspectorRig({ nodes: [entity('n1', [property('holder', 'Jordan'), leftOut])] });
    select(rig.state, 'n1');
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    expect(screen.getByText('Left out whole. It is never equal to another value and is never counted as present.')).toBeTruthy();
    expect(screen.getByText('Copy all properties writes "[left out: over 1,024 bytes]" in place of the devices value.')).toBeTruthy();
    const names = [...document.querySelectorAll('.inspector-copy-all button')].map((button) => button.getAttribute('aria-label'));
    expect(names).toEqual(['Copy ID', 'Copy all properties']);
  });

  it('adds no left-out sentence to a cut or a whole property', () => {
    const rig = inspectorRig({ nodes: [entity('n1', [property('holder', 'Jordan'), cut('note', 'Dear claims team')])] });
    select(rig.state, 'n1');
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    expect(screen.queryByText(/Left out whole/)).toBeNull();
  });
});
