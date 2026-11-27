import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ApiFailure, ApiResult } from '../api/client.js';
import type { SourceProfile } from '@neburyx/contracts';
import { PACKS, packEdge, packNode, packOf, type Pack } from './table-kit.js';
import { loadGraph } from '../workspace/context-menu-kit.js';
import { drawer, open, settle, tableWorkspace } from './table-workspace-kit.js';

const tool = (): HTMLElement => screen.getByRole('button', { name: 'Table columns' });
const menu = (): HTMLElement => screen.getByRole('dialog', { name: 'Columns' });
const close = (): HTMLElement => within(menu()).getByRole('button', { name: 'Close Columns' });
const caption = 'CONFIGURED PROPERTIES · neburyx.yaml';
const busy = { code: 'INTERNAL_ERROR', message: 'x', retryable: true, traceId: 'tr-example-0001' } as unknown as ApiFailure;

/** The pack's profile with each type listing a labelled property with a unit, a bare key, a key with a unit and a long key, in that order. */
function withNamedProperties(pack: Pack): Pack {
  const extra = ['p-label', 'p-bare', 'p-unit', 'p-long-key-that-is-cut'];
  const propertyDisplay = { 'p-label': { label: 'Label one', unit: 'u1' }, 'p-unit': { unit: 'u2' } };
  const entityTypes = pack.profile.entityTypes.map((type) => ({ ...type, properties: [...extra], propertyDisplay }));
  return { ...pack, profile: { ...pack.profile, entityTypes } };
}

describe.each(PACKS)('the Columns menu from the keyboard over the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const a = packNode('e1', first.type);
  const b = packNode('e2', second.type);

  it('puts the focus on the first box that can be changed when it opens: Type on Entities, From on Relationships', async () => {
    await tableWorkspace(pack, [a, b], [packEdge('r1', a, b)]);
    open();
    fireEvent.click(tool());
    expect(document.activeElement).toBe(within(menu()).getByRole('checkbox', { name: 'Type' }));
    fireEvent.click(close());
    fireEvent.click(screen.getByRole('tab', { name: /^Relationships/ }));
    fireEvent.click(tool());
    expect(document.activeElement).toBe(within(menu()).getByRole('checkbox', { name: 'From' }));
  });

  it('goes from the tool into the menu on Tab and back to the tool on Shift+Tab from ×, keeping it open', async () => {
    await tableWorkspace(pack, [a, b], []);
    open();
    fireEvent.click(tool());
    tool().focus();
    fireEvent.keyDown(tool(), { key: 'Tab' });
    expect(document.activeElement).toBe(close());
    fireEvent.keyDown(close(), { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(tool());
    expect(screen.queryByRole('dialog', { name: 'Columns' })).not.toBeNull();
  });

  it('opens the drawer on the tab last used, with the menu, when the drawer is closed; closing the menu leaves the drawer open', async () => {
    await tableWorkspace(pack, [a, b], [packEdge('r1', a, b)]);
    open();
    fireEvent.click(screen.getByRole('tab', { name: /^Relationships/ }));
    open();
    expect(drawer()).toBeNull();
    fireEvent.click(tool());
    expect(drawer()).not.toBeNull();
    expect(screen.getByRole('tab', { name: /^Relationships/ }).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(within(menu()).getByRole('checkbox', { name: 'From' }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Columns' })).toBeNull();
    expect(drawer()).not.toBeNull();
  });
});

describe.each(PACKS)('the property section of the Columns menu over the %s pack', (name) => {
  const pack = packOf(name);
  const [first] = pack.types;

  it('says properties are listed once items are loaded when nothing is, keeping the caption, the footnote and the built-in boxes', async () => {
    await tableWorkspace(pack, [], []);
    open();
    fireEvent.click(tool());
    expect(within(menu()).getByText('Properties are listed once items are loaded.')).toBeTruthy();
    expect(within(menu()).getByText(caption)).toBeTruthy();
    expect(within(menu()).getByText('Only properties marked in neburyx.yaml are listed.')).toBeTruthy();
    expect(within(menu()).queryByRole('list', { name: caption })).toBeNull();
    fireEvent.click(within(menu()).getByRole('checkbox', { name: 'Type' }));
    expect(within(screen.getByRole('grid')).getAllByRole('columnheader').map((cell) => cell.textContent)).not.toContain('Type');
  });

  it('says no property is mapped when the loaded types list none', async () => {
    const bare: Pack = { ...pack, profile: { ...pack.profile, entityTypes: pack.profile.entityTypes.map((type) => ({ ...type, properties: [] })) } };
    await tableWorkspace(bare, [packNode('e1', first.type)], []);
    open();
    fireEvent.click(tool());
    expect(within(menu()).getByText('No properties are mapped for these types.')).toBeTruthy();
    expect(within(menu()).queryByRole('list', { name: caption })).toBeNull();
  });

  it('shows the failure with its trace and Try again when the profile cannot be read, keeps the built-in boxes working, and after a retry that works lists the properties with the focus on the first; the retry is the one request', async () => {
    const answers: ((answer: ApiResult<SourceProfile>) => void)[] = [];
    let reads = 0;
    const named = withNamedProperties(pack);
    const { calls } = await tableWorkspace(named, [packNode('e1', first.type)], [], {
      getProfile: () => {
        reads += 1;
        return reads === 1 ? Promise.resolve({ ok: false, failure: busy }) : new Promise((resolve) => answers.push(resolve));
      },
    });
    open();
    fireEvent.click(tool());
    expect(menu().querySelector('.failure-notice')?.textContent).toContain('tr-example-0001');
    const retry = within(menu()).getByRole('button', { name: 'Try again to read the source profile for columns' });
    fireEvent.click(within(menu()).getByRole('checkbox', { name: 'Type' }));
    expect(within(screen.getByRole('grid')).getAllByRole('columnheader').map((cell) => cell.textContent)).not.toContain('Type');
    const before = calls.length;
    retry.focus();
    fireEvent.click(retry);
    await act(async () => answers[0]?.({ ok: true, value: named.profile }));
    await settle();
    expect(calls.slice(before)).toEqual(['getProfile']);
    const list = within(menu()).getByRole('list', { name: caption });
    expect(document.activeElement).toBe(within(list).getAllByRole('checkbox')[0]);
  });

  it('after a retry that ends in a sentence, puts the focus on the sentence, and later loads do not take the focus from where it is', async () => {
    const named = withNamedProperties(pack);
    let reads = 0;
    const { state } = await tableWorkspace(named, [], [], { getProfile: async () => { reads += 1; return reads === 1 ? { ok: false, failure: busy } : { ok: true, value: named.profile }; } });
    open();
    fireEvent.click(tool());
    fireEvent.click(within(menu()).getByRole('button', { name: 'Try again to read the source profile for columns' }));
    await settle();
    expect(document.activeElement).toBe(within(menu()).getByText('Properties are listed once items are loaded.'));
    tool().focus();
    fireEvent.keyDown(tool(), { key: 'Tab' });
    const closeButton = document.activeElement;
    act(() => loadGraph(state, [packNode('e1', first.type)], []));
    await settle();
    expect(within(menu()).getByRole('list', { name: caption })).toBeTruthy();
    expect(document.activeElement).toBe(closeButton);
  });

  it('shows the failure the page strip already announces without a second alert, on opening and after a retry that fails again, with a Try again of its own name', async () => {
    let reads = 0;
    await tableWorkspace(pack, [packNode('e1', first.type)], [], { getProfile: async () => { reads += 1; return { ok: false, failure: { ...busy } }; } });
    const alerts = (): string[] => screen.queryAllByRole('alert').map((alert) => alert.textContent ?? '');
    expect(alerts()).toHaveLength(1);
    open();
    fireEvent.click(tool());
    expect(menu().querySelector('.failure-notice')?.textContent).toContain('tr-example-0001');
    expect(within(menu()).queryAllByRole('alert')).toHaveLength(0);
    expect(alerts()).toHaveLength(1);
    const strip = within(screen.getByRole('group', { name: 'Notices' })).getByRole('button', { name: 'Try again to read the source profile' });
    const own = within(menu()).getByRole('button', { name: 'Try again to read the source profile for columns' });
    expect(own).not.toBe(strip);
    fireEvent.click(own);
    await settle();
    expect(reads).toBe(2);
    expect(alerts()).toHaveLength(1);
    expect(within(menu()).queryAllByRole('alert')).toHaveLength(0);
    fireEvent.click(within(screen.getByRole('group', { name: 'Notices' })).getByRole('button', { name: 'Try again to read the source profile' }));
    await settle();
    expect(reads).toBe(3);
  });

  it('after a retry that fails again, leaves the focus alone when a later read of the profile works', async () => {
    const named = withNamedProperties(pack);
    let reads = 0;
    await tableWorkspace(named, [packNode('e1', first.type)], [], { getProfile: async () => { reads += 1; return reads <= 2 ? { ok: false, failure: { ...busy } } : { ok: true, value: named.profile }; } });
    open();
    fireEvent.click(tool());
    fireEvent.click(within(menu()).getByRole('button', { name: 'Try again to read the source profile for columns' }));
    await settle();
    expect(menu().querySelector('.failure-box')).not.toBeNull();
    const strip = within(screen.getByRole('group', { name: 'Notices' })).getByRole('button', { name: 'Try again to read the source profile' });
    strip.focus();
    fireEvent.click(strip);
    await settle();
    const list = within(menu()).getByRole('list', { name: caption });
    expect(within(list).getAllByRole('checkbox')).not.toContain(document.activeElement);
  });

  it('after a retry that finds nothing mapped, puts the focus on that sentence', async () => {
    const bare: Pack = { ...pack, profile: { ...pack.profile, entityTypes: pack.profile.entityTypes.map((type) => ({ ...type, properties: [] })) } };
    let reads = 0;
    await tableWorkspace(bare, [packNode('e1', first.type)], [], { getProfile: async () => { reads += 1; return reads === 1 ? { ok: false, failure: busy } : { ok: true, value: bare.profile }; } });
    open();
    fireEvent.click(tool());
    fireEvent.click(within(menu()).getByRole('button', { name: 'Try again to read the source profile for columns' }));
    await settle();
    expect(document.activeElement).toBe(within(menu()).getByText('No properties are mapped for these types.'));
  });

  it('names a property by its label in the text font, or by its key in mono, with the unit in grey after it, and the box by label, key and unit', async () => {
    await tableWorkspace(withNamedProperties(pack), [packNode('e1', first.type)], []);
    open();
    fireEvent.click(tool());
    const list = within(menu()).getByRole('list', { name: caption });
    const rows = within(list).getAllByRole('listitem');
    expect(within(list).getAllByRole('checkbox').map((box) => box.getAttribute('aria-label'))).toEqual(['Label one, p-label, u1', 'p-bare', 'p-unit, u2', 'p-long-key-that-is-cut']);
    expect(rows.map((row) => row.querySelector('.table-columns-property')?.hasAttribute('data-key'))).toEqual([false, true, true, true]);
    expect(rows[0]?.querySelector('.table-columns-name')?.textContent).toBe('Label one');
    expect(rows[0]?.querySelector('.table-columns-unit')?.textContent).toBe(' (u1)');
    expect(rows[2]?.querySelector('.table-columns-unit')?.textContent).toBe(' (u2)');
  });

  it('shows a cut name in full in a tip on hover and on focus, and no tip for a name that fits', async () => {
    await tableWorkspace(withNamedProperties(pack), [packNode('e1', first.type)], []);
    open();
    fireEvent.click(tool());
    const list = within(menu()).getByRole('list', { name: caption });
    const [labelled, , , long] = within(list).getAllByRole('listitem');
    const cut = long?.querySelector<HTMLElement>('.table-columns-name');
    if (labelled === undefined || long === undefined || cut === null || cut === undefined) throw new Error('no rows');
    Object.defineProperty(cut, 'scrollWidth', { configurable: true, value: 300 });
    Object.defineProperty(cut, 'clientWidth', { configurable: true, value: 200 });
    fireEvent.mouseEnter(labelled);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseEnter(long);
    expect(screen.getByRole('tooltip').textContent).toBe('p-long-key-that-is-cut');
    expect(screen.getByRole('tooltip').hasAttribute('data-mono')).toBe(true);
    fireEvent.mouseLeave(long);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(within(long).getByRole('checkbox'));
    expect(screen.getByRole('tooltip').textContent).toBe('p-long-key-that-is-cut');
    // the list scrolls the focused row into view: the tip follows it, and goes once the row is out of the list's view
    const rect = (top: number, bottom: number): DOMRect => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });
    list.getBoundingClientRect = () => rect(100, 194);
    long.getBoundingClientRect = () => rect(150, 176);
    fireEvent.scroll(list);
    expect(screen.getByRole('tooltip').textContent).toBe('p-long-key-that-is-cut');
    long.getBoundingClientRect = () => rect(200, 226);
    fireEvent.scroll(list);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});

describe('where the Columns menu stands', () => {
  const pack = packOf('banking-fraud');
  const [first] = pack.types;
  const lane = (): HTMLElement | null => document.querySelector('.table-columns-lane');

  it('stands 40 px in from the right with nothing there, 16 px left of a right-hand panel, and 16 px in beside a dock', async () => {
    await tableWorkspace(pack, [packNode('e1', first.type)], []);
    open();
    fireEvent.click(tool());
    expect(lane()?.style.right).toBe('40px');
    const region = document.querySelector<HTMLElement>('.canvas-column > .canvas-region');
    if (region === null) throw new Error('no canvas region');
    await act(async () => region.style.setProperty('--panel-reserved-right', '336px'));
    expect(lane()?.style.right).toBe('352px');
    await act(async () => region.style.removeProperty('--panel-reserved-right'));
    expect(lane()?.style.right).toBe('40px');
    const dock = document.createElement('aside');
    dock.className = 'panel-dock';
    await act(async () => document.querySelector('.workspace-stage')?.append(dock));
    expect(lane()?.style.right).toBe('16px');
  });
});
