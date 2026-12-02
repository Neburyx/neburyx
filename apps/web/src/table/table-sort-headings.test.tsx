import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { GraphProperty, SourceProfile } from '@neburyx/contracts';
import { ENTITY_COLUMNS } from './columns.js';
import { PACKS, packEdge, packNode, packOf, type Pack } from './table-kit.js';
import { open, tableWorkspace } from './table-workspace-kit.js';
import { drawnText } from '../test-utils.js';

// a heading also holds its column's filter funnel, named "Filter …"
const SORT_BUTTON = { name: (name: string) => !name.startsWith('Filter ') };

const css = (name: string): string => readFileSync(join(import.meta.dirname, '../styles', name), 'utf8');
const rule = (selector: string): string => {
  const at = css('table.css').indexOf(`${selector} {`);
  if (at < 0) throw new Error(`no rule for ${selector}`);
  return css('table.css').slice(at, css('table.css').indexOf('}', at));
};
const token = (name: string): string => new RegExp(`${name}: ([^;]+);`).exec(css('tokens.css'))?.[1] ?? '';

const grid = (): HTMLElement => screen.getByRole('grid');
const heading = (name: string): HTMLElement => within(grid()).getByRole('columnheader', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) });
const turn = (label: RegExp): void => {
  if (screen.queryByRole('dialog', { name: 'Columns' }) === null) fireEvent.click(screen.getByRole('button', { name: 'Table columns' }));
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Columns' })).getByRole('checkbox', { name: label }));
};
/** jsdom lays nothing out, so a label is made to read as wider than its box. */
const cut = (target: HTMLElement): void => {
  const label = target.querySelector<HTMLElement>('.table-sort-label');
  if (label === null) throw new Error('no label');
  Object.defineProperty(label, 'scrollWidth', { configurable: true, value: 200 });
  Object.defineProperty(label, 'clientWidth', { configurable: true, value: 100 });
};

function withNumber(pack: Pack): Pack {
  const entityTypes = pack.profile.entityTypes.map((type): SourceProfile['entityTypes'][number] => ({ ...type, properties: [...type.properties, 'p-long', 'p-amount'], propertyDisplay: { 'p-long': { label: 'A label longer than its column' }, 'p-amount': { label: 'Amount', unit: 'u1' } }, filterKinds: { 'p-amount': 'number' } }));
  return { ...pack, profile: { ...pack.profile, entityTypes } };
}

describe.each(PACKS)('the sortable headings over the %s pack', (name) => {
  const pack = withNumber(packOf(name));
  const [first] = pack.types;
  const amount: GraphProperty = { key: 'p-amount', value: 3, dataClass: 'number', masked: false };
  const a = packNode('e1', first.type, [amount]);
  const b = packNode('e2', first.type);

  it('put Last observed\'s info icon inside the label, before the mark, and keep its tip with the sort', async () => {
    await tableWorkspace(pack, [a, b], [packEdge('r1', a, b, '2026-10-01T00:00:00Z')]);
    open();
    const last = heading('Last observed');
    fireEvent.keyDown(last, { key: 'Enter' });
    const button = within(last).getByRole('button', SORT_BUTTON);
    expect([...button.children].map((part) => part.className)).toEqual(['table-sort-label', 'table-sort-mark']);
    expect(drawnText(button.querySelector('.table-sort-label'))).toBe('Last observed (UTC)[info]');
    expect(button.querySelector('.table-sort-mark')?.textContent).toBe('↑');
    fireEvent.mouseEnter(last);
    expect(screen.getByRole('tooltip').textContent).toContain('From loaded relationships');
  });

  it('show a cut label in full in a tip at the column\'s left edge, at the right edge in a number column, and close it with Escape', async () => {
    await tableWorkspace(pack, [a, b], []);
    open();
    turn(/^A label longer/);
    turn(/^Amount/);
    const long = heading('A label longer');
    fireEvent.mouseEnter(long);
    expect(screen.queryByRole('tooltip')).toBeNull();
    cut(long);
    fireEvent.mouseEnter(long);
    const tip = screen.getByRole('tooltip');
    expect(tip.textContent).toBe('A label longer than its column');
    expect(tip.classList.contains('table-heading-tip-label')).toBe(true);
    expect(tip.style.right).toBe('');
    fireEvent.keyDown(long, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    const number = heading('Amount');
    expect(number.classList.contains('table-cell-number')).toBe(true);
    cut(number);
    fireEvent.focus(number);
    expect(screen.getByRole('tooltip').style.left).toBe('');
    expect(screen.getByRole('tooltip').style.right).not.toBe('');
  });

  it('offer no sort on Inspect, and say "masked" with no button on a masked column', async () => {
    const masked = packNode('e3', first.type, [{ key: 'p-amount', value: '•', dataClass: 'number', masked: true }]);
    await tableWorkspace(pack, [a, b, masked], []);
    open();
    const inspect = within(grid()).getAllByRole('columnheader').at(-1);
    expect(inspect?.querySelector('button')).toBeNull();
    turn(/^Amount/);
    expect(within(heading('Amount')).queryByRole('button', SORT_BUTTON)).toBeNull();
    expect(heading('Amount').querySelector('.table-heading-masked')?.textContent).toBe('masked');
    expect(heading('Amount').querySelector('.table-sort-mark')).toBeNull();
    // the label is cut, never the word
    expect(heading('Amount').querySelector('.table-heading-masked-line > .table-sort-label')?.textContent).toBe('Amount (u1)');
    cut(heading('Amount'));
    fireEvent.mouseEnter(heading('Amount'));
    expect(screen.getByRole('tooltip').textContent).toBe('Amount (u1)');
  });
});

describe('the look of the sortable headings', () => {
  it('draws the mark 12 px wide, 6 px from the label, Semi Bold in the accent when sorted and grey "↕" only on hover and focus', () => {
    expect(token('--table-sort-mark-width')).toBe('12px');
    expect(token('--table-sort-gap')).toBe('6px');
    expect(token('--table-sort-idle')).toBe('#646d80');
    expect(token('--color-accent')).toBe('#5264a7');
    expect(rule('.table-sort-mark')).toMatch(/width: var\(--table-sort-mark-width\);[\s\S]*margin-left: var\(--table-sort-gap\);[\s\S]*color: var\(--color-accent\);[\s\S]*font-weight: var\(--font-weight-semibold\);/);
    expect(rule('.table-sort:not([data-sorted]) .table-sort-mark')).toMatch(/display: none;[\s\S]*color: var\(--table-sort-idle\);/);
    expect(rule('.table-sort:not([data-sorted]) .table-sort-mark::before')).toContain("content: '↕';");
    expect(css('table.css')).toContain('.table-row-head .table-cell:hover .table-sort:not([data-sorted]) .table-sort-mark,\n.table-row-head .table-cell:focus-visible .table-sort:not([data-sorted]) .table-sort-mark,\n.table-row-head .table-cell:has(.table-sort:focus-visible) .table-sort:not([data-sorted]) .table-sort-mark {\n  display: inline-block;');
  });

  it('draws the heading\'s ring, and no ring of the button, when a key is pressed with the focus on the button', () => {
    // the one sheet where a control's own outline may be removed, beside the ring drawn in its place
    expect(css('base.css')).toMatch(/\.table-sort:focus-visible \{\s*outline: none;\s*\}/);
    expect(rule('.table-row-head .table-cell:has(.table-sort:focus-visible)')).toMatch(/outline: var\(--border-width-thick\) solid var\(--color-accent\);[\s\S]*outline-offset: calc\(-1 \* var\(--border-width-thick\)\);/);
    expect(css('table.css')).toContain('.table-row-head .table-cell:has(.table-sort:focus-visible) .table-sort:not([data-sorted]) .table-sort-mark {');
  });

  it('cuts the label, never the mark, puts a number column\'s mark before its label, and says "masked" 6 px after the label in 11 px grey', () => {
    expect(rule('.table-sort-label')).toMatch(/min-width: 0;[\s\S]*text-overflow: ellipsis;/);
    expect(rule('.table-sort-mark')).toContain('flex: none;');
    expect(rule('.table-cell-number .table-sort')).toContain('flex-direction: row-reverse;');
    expect(rule('.table-cell-number .table-sort-mark')).toMatch(/margin-right: var\(--table-sort-gap\);[\s\S]*margin-left: 0;/);
    expect(rule('.table-heading-masked-line')).toMatch(/display: inline-flex;[\s\S]*max-width: 100%;/);
    expect(rule('.table-heading-masked')).toContain('flex: none;');
    expect(rule('.table-heading-masked')).toMatch(/margin-left: var\(--table-sort-gap\);[\s\S]*color: var\(--table-sort-idle\);[\s\S]*font-size: var\(--font-size-caption\);/);
    expect(token('--font-size-caption')).toBe('11px');
  });

  it('gives a cut label\'s tip one line up to 420 px, then wraps it', () => {
    expect(token('--table-tip-width')).toBe('420px');
    expect(rule('.table-heading-tip.table-heading-tip-label')).toMatch(/width: max-content;[\s\S]*max-width: var\(--table-tip-width\);/);
  });

  it('stretches a number column\'s heading across its cell, so its ring and hover cover the whole heading as in T4e', () => {
    expect(rule('.table-row-head .table-cell-number')).toContain('justify-self: stretch;');
  });

  it('gives a cut label\'s tip the 0 4 14 shadow T4s draws, and leaves the column tip\'s own', () => {
    expect(rule('.table-heading-tip.table-heading-tip-label')).toContain('box-shadow: var(--table-tip-label-shadow);');
    expect(token('--table-tip-label-shadow')).toBe('0 4px 14px rgba(38, 49, 73, 0.12)');
    expect(rule('.table-heading-tip')).toContain('box-shadow: var(--table-tip-shadow);');
  });

  it('makes Neighbors (loaded) 144 px wide, so its label and mark fit uncut', () => {
    expect(ENTITY_COLUMNS.find((spec) => spec.id === 'neighbors')?.width).toBe(144);
  });
});
