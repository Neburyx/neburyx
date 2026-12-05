import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { GraphProperty } from '@neburyx/contracts';
import { entity, inspectorRig, property, select } from './inspector-kit.js';

const written: string[] = [];
const cut = (key: string, value: unknown, limit = 1024, masked = false): GraphProperty => ({ ...property(key, value, 'text', masked), truncated: { limit } });

async function open(properties: GraphProperty[]) {
  written.length = 0;
  const session = userEvent.setup();
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(async (text: string) => void written.push(text));
  const rig = inspectorRig({ nodes: [entity('n1', properties)] });
  select(rig.state, 'n1');
  fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
  return session;
}
function row(key: string): Element {
  const found = [...document.querySelectorAll('.inspector-properties .inspector-row')].find((r) => r.querySelector('dt')?.textContent === key);
  if (found === undefined) throw new Error(`no row ${key}`);
  return found;
}

describe('a cut property in the Properties tab', () => {
  it('shows the start ending in "…", the chip and the line, and copies the marker with it', async () => {
    const session = await open([property('holder', 'Jordan'), cut('note', 'Dear claims team')]);
    expect(row('note').querySelector('dd')?.textContent).toContain('Dear claims team…');
    expect(row('note').textContent).toContain('Cut at 1,024 bytes');
    expect(row('note').textContent).toContain('Only the first 1,024 bytes were read. This is not the whole value.');
    await session.click(screen.getByRole('button', { name: 'Copy note' }));
    await session.click(screen.getByRole('button', { name: 'Copy all properties' }));
    expect(written).toEqual(['Dear claims team… [cut at 1,024 bytes]', 'holder: Jordan\nnote: Dear claims team… [cut at 1,024 bytes]']);
  });

  it('shows a value without the label exactly as before', async () => {
    await open([property('holder', 'Jordan')]);
    expect(row('holder').querySelector('dd')?.innerHTML).toBe('Jordan');
  });

  it('shows the mask and no chip for a masked cut value', async () => {
    const session = await open([cut('phone', '+1 ••• ••• ••42', 1024, true)]);
    expect(row('phone').textContent).not.toContain('Cut at');
    await session.click(screen.getByRole('button', { name: 'Copy phone' }));
    expect(written).toEqual(['+1 ••• ••• ••42']);
  });

  it('shows a left-out value as "Left out · over N bytes", with its line, and copies the marker', async () => {
    const session = await open([cut('blob', undefined, 2048)]);
    expect(row('blob').textContent).toContain('Left out · over 2,048 bytes');
    expect(row('blob').textContent).toContain('This value is over the size limit of this read, so it was not returned.');
    expect(row('blob').textContent).not.toContain('unavailable');
    await session.click(screen.getByRole('button', { name: 'Copy blob' }));
    expect(written).toEqual(['[left out: over 2,048 bytes]']);
  });

  it('offers no "Show full value" control', async () => {
    await open([cut('note', 'abc')]);
    expect(screen.queryByText(/show full value/i)).toBeNull();
  });
  it('says under the copy actions what Copy all properties adds after a cut value, and says nothing for a whole one', async () => {
    await open([cut('note', 'Dear claims team'), property('holder', 'Jordan')]);
    expect(screen.getByText('Copy all properties adds "[cut at 1,024 bytes]" after the note value.')).toBeTruthy();
    expect(document.querySelectorAll('.inspector-properties > .cut-line')).toHaveLength(1);
  });
});
