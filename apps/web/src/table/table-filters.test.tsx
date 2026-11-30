import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GraphProperty, ReadRefsResponse, SourceProfile } from '@neburyx/contracts';
import type { ApiResult } from '../api/client.js';
import { maskSwitchOf } from '../mask/mask-switch.js';
import { elementKey } from '../state/keys.js';
import { NO_NARROWING } from './filter-model.js';
import { loadGraph } from '../workspace/context-menu-kit.js';
import { PACKS, packEdge, packNode, packOf, textProperty, type Pack } from './table-kit.js';
import { open, rowTitles, settle, tableWorkspace, toggle } from './table-workspace-kit.js';

const region = (): HTMLElement => screen.getByRole('region', { name: 'Table' });
const grid = (): HTMLElement => screen.getByRole('grid');
const search = (): HTMLInputElement => within(region()).getByRole('textbox', { name: 'Search rows' });
const type = (text: string): void => void fireEvent.change(search(), { target: { value: text } });
const count = (): string | undefined => region().querySelector('.table-count')?.textContent ?? undefined;
const clearAll = (): HTMLElement => within(region()).getByRole('button', { name: 'Clear all filters and search' });
const heading = (name: string): HTMLElement => within(grid()).getByRole('columnheader', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) });
const funnel = (name: string): HTMLElement => within(heading(name)).getByRole('button', { name: new RegExp(`^Filter ${name.replace(/[()]/g, '\\$&')}`) });
const popover = (): HTMLElement => screen.getByRole('dialog', { name: (name) => name !== 'Columns' });
const tab = (name: RegExp): void => void fireEvent.click(within(region()).getByRole('tab', { name }));
const note = (): string | undefined => region().querySelector('.table-note-bar .table-note-words')?.textContent ?? undefined;
const synced = (): string => region().querySelector('.table-synced')?.textContent ?? '';
const columnsMenu = (): HTMLElement => {
  if (screen.queryByRole('dialog', { name: 'Columns' }) === null) fireEvent.click(screen.getByRole('button', { name: 'Table columns' }));
  return screen.getByRole('dialog', { name: 'Columns' });
};
const turn = (label: string): void => void fireEvent.click(within(columnsMenu()).getByRole('checkbox', { name: label }));
const number = (key: string, value: number): GraphProperty => ({ key, value, dataClass: 'number', masked: false });
const pause = (ms: number): Promise<void> => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));

/** The pack's profile with the first type listing `extra`, `personal` of them marked as personal data, and its title made of personal data when `titled`. */
function withProperties(pack: Pack, extra: readonly string[], personal: readonly string[], titled = false): Pack {
  const entityTypes = pack.profile.entityTypes.map((entry, at): SourceProfile['entityTypes'][number] => (at === 0 ? { ...entry, properties: [...entry.properties, ...extra], pii: [...personal], titleUsesPii: titled } : { ...entry, pii: [] }));
  return { ...pack, profile: { ...pack.profile, entityTypes } };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(PACKS)('the table search and filters over the %s pack', (name) => {
  const base = packOf(name);
  const [first, second] = base.types;
  const [key1 = ''] = first.keys;
  const pack = withProperties(base, ['p-amount', 'p-secret'], ['p-secret']);
  const ten = packNode('e10', first.type, [textProperty(key1, 'AC-10'), number('p-amount', 5), textProperty('p-secret', 'Holder')]);
  const two = packNode('e2', first.type, [textProperty(key1, 'AC-2'), number('p-amount', 120)]);
  const three = packNode('e3', second.type);
  const nodes = [ten, two, three];
  const edges = [packEdge('r1', ten, two, '2026-10-01T09:40:00Z'), packEdge('r2', two, three, '2026-10-05T00:00:00Z')];

  describe('Search rows', () => {
    it('narrows the rows at each keystroke to those holding every word, counts them against the shown rows, and changes nothing else', async () => {
      const { calls } = await tableWorkspace(pack, nodes, edges);
      open();
      const toggleText = toggle().textContent;
      const asked = calls.length;
      expect(count()).toBeUndefined();
      type('title E1');
      expect(rowTitles()).toEqual(['Title e10']);
      expect(count()).toBe('1 of 3 loaded rows');
      expect(grid().getAttribute('aria-rowcount')).toBe('2');
      type('ac- title');
      expect(rowTitles()).toEqual(['Title e10', 'Title e2']);
      expect(toggle().textContent).toBe(toggleText);
      expect(within(region()).getByRole('tab', { name: /^Entities/ }).textContent).toContain('3');
      expect(calls.length).toBe(asked);
    });

    it('never matches the words of an empty cell, a mask or Inspect, and shows the no-match words with Clear all, which gives the focus to the search', async () => {
      const masked = packNode('e5', first.type, [{ key: key1, value: '•••', dataClass: 'text', masked: true }]);
      await tableWorkspace(pack, [...nodes, masked], edges);
      open();
      for (const words of ['Inspect', '•••', 'unavailable', 'masked']) {
        type(words);
        expect(rowTitles()).toEqual([]);
      }
      expect(count()).toBe('0 of 4 loaded rows');
      expect(region().querySelector('.table-no-match')?.textContent).toBe('No rows match the search and filters.Clear allThe graph is not changed by the search or the filters.');
      fireEvent.click(within(region().querySelector('.table-no-match') as HTMLElement).getByRole('button', { name: 'Clear all filters and search' }));
      expect(rowTitles()).toHaveLength(4);
      expect(count()).toBeUndefined();
      expect(document.activeElement).toBe(search());
    });

    it('clears the text with × and keeps the focus in the field', async () => {
      await tableWorkspace(pack, nodes, edges);
      open();
      type('e10');
      fireEvent.click(within(region()).getByRole('button', { name: 'Clear the search' }));
      expect(search().value).toBe('');
      expect(rowTitles()).toHaveLength(3);
      expect(document.activeElement).toBe(search());
    });

    it('keeps each tab its own text and count', async () => {
      await tableWorkspace(pack, nodes, edges);
      open();
      type('e10');
      tab(/^Relationships/);
      expect(search().value).toBe('');
      expect(count()).toBeUndefined();
      type('e3');
      expect(count()).toBe('1 of 2 loaded rows');
      tab(/^Entities/);
      expect(search().value).toBe('e10');
      expect(count()).toBe('1 of 3 loaded rows');
    });

    it('keeps a selected row that the search leaves out selected, and says it is not listed', async () => {
      const { state } = await tableWorkspace(pack, nodes, edges);
      open();
      act(() => state.presentation.select([elementKey(three.ref)]));
      type('e10');
      expect(synced()).toBe('1 selected · 1 not listed');
      expect(state.presentation.view.getState().selection.has(elementKey(three.ref))).toBe(true);
    });

    it('shows the empty state of the canvas, not the no-match words, when the canvas shows no row', async () => {
      const { state } = await tableWorkspace(pack, [], []);
      act(() => state.presentation.setTableNarrowing('entities', { ...NO_NARROWING, search: 'x' }));
      open();
      expect(region().querySelector('.table-no-match')).toBeNull();
      expect(region().querySelector('.table-empty')).not.toBeNull();
    });

    it('says the count once typing has paused for a second', async () => {
      await tableWorkspace(pack, nodes, edges);
      open();
      const said = (): string => document.querySelector('.table-narrowing-status')?.textContent ?? '';
      type('e1');
      await pause(500);
      type('e10');
      await pause(600);
      expect(said()).toBe('');
      await pause(500);
      expect(said()).toBe('1 of 3 loaded rows');
    });
  });

  describe('the column filters', () => {
    it('opens a text popover from the funnel with the focus in its field, narrows as typed, fills the funnel, and closes onto the funnel with Esc', async () => {
      await tableWorkspace(pack, nodes, edges);
      open();
      fireEvent.click(funnel('Entity'));
      expect(within(popover()).getByText('Entity · text')).toBeTruthy();
      expect(document.activeElement).toBe(within(popover()).getByRole('textbox', { name: 'Contains' }));
      fireEvent.change(within(popover()).getByRole('textbox', { name: 'Contains' }), { target: { value: 'e2' } });
      expect(rowTitles()).toEqual(['Title e2']);
      expect(funnel('Entity').getAttribute('aria-label')).toBe('Filter Entity, active');
      expect(count()).toBe('1 of 3 loaded rows');
      fireEvent.keyDown(within(popover()).getByRole('textbox', { name: 'Contains' }), { key: 'Escape' });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(funnel('Entity'));
    });

    it('names each heading by its label, and "masked" where shown, never by its funnel too', async () => {
      const masked = packNode('e5', first.type, [{ key: key1, value: '•••', dataClass: 'text', masked: true }]);
      await tableWorkspace(pack, [...nodes, masked], edges);
      open();
      turn('Neighbors (loaded)');
      expect(within(grid()).getByRole('columnheader', { name: 'Entity' })).toBeTruthy();
      expect(within(grid()).getByRole('columnheader', { name: 'Neighbors (loaded)' })).toBeTruthy();
      expect(within(grid()).getByRole('columnheader', { name: 'Key property masked' })).toBeTruthy();
      expect(funnel('Neighbors (loaded)')).toBeTruthy();
    });

    it('lists the values with their loaded counts, narrows to the ticked ones, and combines with the search and the other filters', async () => {
      await tableWorkspace(pack, nodes, edges);
      open();
      fireEvent.click(funnel('Type'));
      const choices = within(popover()).getAllByRole('checkbox').map((box) => box.closest('li')?.textContent);
      expect(choices).toEqual([`${first.label}2`, `${second.label}1`]);
      fireEvent.click(within(popover()).getByRole('checkbox', { name: first.label }));
      expect(rowTitles()).toEqual(['Title e10', 'Title e2']);
      type('e2');
      expect(rowTitles()).toEqual(['Title e2']);
      fireEvent.click(within(popover()).getByRole('button', { name: 'Clear' }));
      expect(rowTitles()).toEqual(['Title e2']);
      expect(funnel('Type').getAttribute('aria-label')).toBe('Filter Type');
    });

    it('narrows a number column to an inclusive range, leaving out a row with no value, and says a range that does not read', async () => {
      await tableWorkspace(pack, nodes, edges);
      open();
      turn('p-amount');
      fireEvent.click(funnel('p-amount'));
      const low = within(popover()).getByRole('textbox', { name: 'Minimum' });
      fireEvent.change(low, { target: { value: '5' } });
      expect(rowTitles()).toEqual(['Title e10', 'Title e2']);
      fireEvent.change(within(popover()).getByRole('textbox', { name: 'Maximum' }), { target: { value: '1,000' } });
      fireEvent.change(low, { target: { value: '6' } });
      expect(rowTitles()).toEqual(['Title e2']);
      fireEvent.change(low, { target: { value: 'six' } });
      fireEvent.blur(low);
      expect(within(popover()).getByRole('alert').textContent).toBe('Minimum is not a number. This filter is not applied.');
      expect(rowTitles()).toHaveLength(3);
      expect(funnel('p-amount').getAttribute('aria-label')).toBe('Filter p-amount');
    });

    it('narrows Last observed to a range of UTC times, a bound spanning its minute', async () => {
      await tableWorkspace(pack, nodes, edges);
      open();
      fireEvent.click(funnel('Last observed (UTC)'));
      expect(within(popover()).getByText('Times are UTC.')).toBeTruthy();
      fireEvent.change(within(popover()).getByRole('textbox', { name: 'To' }), { target: { value: '1 Oct 2026, 09:40' } });
      expect(rowTitles()).toEqual(['Title e10']);
      fireEvent.change(within(popover()).getByRole('textbox', { name: 'From' }), { target: { value: '2026-10-02' } });
      fireEvent.blur(within(popover()).getByRole('textbox', { name: 'From' }));
      expect(within(popover()).getByRole('alert').textContent).toBe('From is after To. This filter is not applied.');
    });

    it('offers no funnel on a property column holding a masked value, and keeps the funnel of Key property, whose masked value is never matched', async () => {
      const masked = packNode('e5', first.type, [{ key: key1, value: '•••', dataClass: 'text', masked: true }, { key: 'p-amount', value: '•••', dataClass: 'number', masked: true }]);
      await tableWorkspace(pack, [...nodes, masked], edges);
      open();
      turn('p-amount');
      expect(within(heading('p-amount')).queryByRole('button', { name: /^Filter/ })).toBeNull();
      expect(heading('p-amount').textContent).toContain('masked');
      fireEvent.click(funnel('Key property'));
      fireEvent.change(within(popover()).getByRole('textbox', { name: 'Contains' }), { target: { value: '•' } });
      expect(rowTitles()).toEqual([]);
    });

    it('keeps the sort while narrowing, and a row that comes back takes its sorted place', async () => {
      await tableWorkspace(pack, nodes, edges);
      open();
      fireEvent.keyDown(heading('Entity'), { key: 'Enter' });
      fireEvent.keyDown(heading('Entity'), { key: 'Enter' });
      expect(rowTitles()).toEqual(['Title e10', 'Title e3', 'Title e2']);
      type('e1');
      expect(rowTitles()).toEqual(['Title e10']);
      type('');
      expect(rowTitles()).toEqual(['Title e10', 'Title e3', 'Title e2']);
    });

    it('drops the filter of a column turned off and says so in the note bar until the next change', async () => {
      const { state } = await tableWorkspace(pack, nodes, edges);
      open();
      turn('p-amount');
      fireEvent.click(funnel('p-amount'));
      fireEvent.change(within(popover()).getByRole('textbox', { name: 'Minimum' }), { target: { value: '100' } });
      expect(rowTitles()).toEqual(['Title e2']);
      turn('p-amount');
      await settle();
      expect(rowTitles()).toHaveLength(3);
      expect(state.presentation.view.getState().tableNarrowing.entities.filters.size).toBe(0);
      expect(note()).toBe('p-amount was turned off, so its filter was cleared.');
      type('e');
      expect(note()).toBeUndefined();
    });

    it('drops, as the mask turns on, the filters on personal data and a search that matched it, keeps the rest, and says so once', async () => {
      const titled = withProperties(base, ['p-amount', 'p-secret'], ['p-secret'], true);
      const answers: ((answer: ApiResult<ReadRefsResponse>) => void)[] = [];
      const { state, client } = await tableWorkspace(titled, nodes, edges, { readRefs: () => new Promise((resolve) => answers.push(resolve)) });
      open();
      turn('p-secret');
      turn('p-amount');
      fireEvent.click(funnel('p-secret'));
      fireEvent.click(within(popover()).getByRole('checkbox', { name: 'Holder' }));
      fireEvent.click(funnel('p-amount'));
      fireEvent.change(within(popover()).getByRole('textbox', { name: 'Minimum' }), { target: { value: '1' } });
      fireEvent.keyDown(within(popover()).getByRole('textbox', { name: 'Minimum' }), { key: 'Escape' });
      type('holder');
      await act(async () => maskSwitchOf(state, client).turn(true));
      await act(async () => answers.at(-1)?.({ ok: true, value: { nodes, edges, missing: { entities: [], edges: [] } } }));
      const left = state.presentation.view.getState().tableNarrowing.entities;
      expect([...left.filters.keys()]).toEqual(['property:p-amount']);
      expect(left.search).toBe('');
      expect(note()).toBe('Masking is on, so the filter on p-secret and the search were cleared.');
    });

    it('drops the filter of a property column a masked value enters, keeps the filter of Key property, and gives the focus the popover held to the column\'s heading', async () => {
      const { state } = await tableWorkspace(pack, nodes, edges);
      open();
      turn('p-amount');
      fireEvent.click(funnel('Key property'));
      fireEvent.change(within(popover()).getByRole('textbox', { name: 'Contains' }), { target: { value: 'AC' } });
      fireEvent.keyDown(within(popover()).getByRole('textbox', { name: 'Contains' }), { key: 'Escape' });
      fireEvent.click(funnel('p-amount'));
      fireEvent.change(within(popover()).getByRole('textbox', { name: 'Minimum' }), { target: { value: '1' } });
      const masked = packNode('e5', first.type, [textProperty(key1, 'AC-5'), { key: 'p-amount', value: '•••', dataClass: 'number', masked: true }]);
      act(() => loadGraph(state, [...nodes, masked], edges));
      await settle();
      expect([...state.presentation.view.getState().tableNarrowing.entities.filters.keys()]).toEqual(['keyProperty']);
      expect(note()).toBe('Masking is on, so the filter on p-amount was cleared.');
      expect(screen.queryByRole('dialog', { name: (name) => name !== 'Columns' })).toBeNull();
      expect(document.activeElement).toBe(heading('p-amount'));
    });

    it('follows its heading row when the note bar above it goes while the popover is open', async () => {
      await tableWorkspace(pack, nodes, edges);
      open();
      turn('p-amount');
      fireEvent.click(funnel('p-amount'));
      fireEvent.change(within(popover()).getByRole('textbox', { name: 'Minimum' }), { target: { value: '100' } });
      turn('p-amount');
      await settle();
      expect(note()).toBeDefined();
      turn('p-amount');
      // the heading row stands lower while the note bar is shown, as it does on the page
      const rowTop = (): number => (region().querySelector('.table-note-bar') === null ? 100 : 132);
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const top = this.classList.contains('table-row-head') ? rowTop() : 0;
        return { top, bottom: top, left: 0, right: 0, x: 0, y: top, width: 0, height: 0, toJSON: () => ({}) };
      });
      fireEvent.click(funnel('p-amount'));
      const before = popover().style.bottom;
      fireEvent.change(within(popover()).getByRole('textbox', { name: 'Minimum' }), { target: { value: '1' } });
      expect(note()).toBeUndefined();
      expect(popover().style.bottom).not.toBe(before);
    });

    it('shows no count and closes its popover while the graph is read again, and says the sort the mask cleared once', async () => {
      const answers: ((answer: ApiResult<ReadRefsResponse>) => void)[] = [];
      const { state, client } = await tableWorkspace(pack, nodes, edges, { readRefs: () => new Promise((resolve) => answers.push(resolve)) });
      open();
      turn('p-secret');
      fireEvent.keyDown(heading('p-secret'), { key: 'Enter' });
      fireEvent.click(funnel('p-secret'));
      fireEvent.click(within(popover()).getByRole('checkbox', { name: 'Holder' }));
      expect(count()).toBe('1 of 3 loaded rows');
      await act(async () => maskSwitchOf(state, client).turn(true));
      expect(count()).toBeUndefined();
      expect(screen.queryByRole('dialog', { name: (name) => name !== 'Columns' })).toBeNull();
      expect(document.querySelector('.table-narrowing-status')?.textContent).toBe('Masking is on, so the filter on p-secret and the sort were cleared.');
      // the sort's own status says nothing new: it still holds the sort as chosen
      expect(document.querySelector('.table-sort-status')?.textContent).toBe('Sorted by p-secret, ascending.');
    });

    it('keeps a search that matched no personal data as the mask turns on', async () => {
      const answers: ((answer: ApiResult<ReadRefsResponse>) => void)[] = [];
      const { state, client } = await tableWorkspace(pack, nodes, edges, { readRefs: () => new Promise((resolve) => answers.push(resolve)) });
      open();
      type('e2');
      await act(async () => maskSwitchOf(state, client).turn(true));
      expect(state.presentation.view.getState().tableNarrowing.entities.search).toBe('e2');
      expect(note()).toBeUndefined();
    });
  });

  describe('the keyboard path', () => {
    it('steps in the heading row through each label and then its funnel, both ways', async () => {
      await tableWorkspace(pack, nodes, edges);
      open();
      act(() => heading('Entity').focus());
      fireEvent.keyDown(heading('Entity'), { key: 'ArrowRight' });
      expect(document.activeElement).toBe(funnel('Entity'));
      fireEvent.keyDown(funnel('Entity'), { key: 'ArrowRight' });
      await settle();
      expect(document.activeElement).toBe(heading('Type'));
      fireEvent.keyDown(heading('Type'), { key: 'ArrowLeft' });
      expect(document.activeElement).toBe(funnel('Entity'));
      fireEvent.keyDown(funnel('Entity'), { key: 'ArrowLeft' });
      expect(document.activeElement).toBe(heading('Entity'));
    });

    it('moves the focus of a row a filter leaves out to the next listed row of the earlier order', async () => {
      const four = packNode('e4', second.type);
      const { state } = await tableWorkspace(pack, [...nodes, four], edges);
      open();
      act(() => grid().querySelector<HTMLElement>('[data-row="1"]')?.focus());
      expect((document.activeElement as HTMLElement | null)?.dataset.item).toBe(elementKey(two.ref));
      act(() => state.presentation.setTableNarrowing('entities', { search: '', filters: new Map([['type', { kind: 'values', chosen: [{ value: second.label }] }]]) }));
      expect(rowTitles()).toEqual(['Title e3', 'Title e4']);
      expect((document.activeElement as HTMLElement | null)?.dataset.item).toBe(elementKey(three.ref));
    });

    it('takes the focus from a row left with no other row to Clear all under the no-match words', async () => {
      const { state } = await tableWorkspace(pack, nodes, edges);
      open();
      const row = grid().querySelector<HTMLElement>('[data-row="0"]');
      act(() => row?.focus());
      act(() => state.presentation.setTableNarrowing('entities', { ...NO_NARROWING, search: 'nothing-holds-this' }));
      expect(document.activeElement?.closest('.table-no-match')).not.toBeNull();
    });
  });

  describe('inside a drill', () => {
    it('narrows the rows the drill lists, counts against them, and keeps the filters when the drill is left', async () => {
      await tableWorkspace(pack, nodes, edges);
      open();
      fireEvent.click(within(grid()).getAllByRole('link')[1] as HTMLElement);
      await pause(80);
      expect(region().querySelector('.table-drill-bar')).not.toBeNull();
      type('e3');
      expect(count()).toBe('1 of 2 loaded rows');
      fireEvent.click(within(region()).getByRole('button', { name: /Show all relationships/ }));
      await pause(80);
      expect(search().value).toBe('e3');
      expect(count()).toBe('1 of 2 loaded rows');
    });

    it('shows the no-match words under the drill bar when its rows leave none', async () => {
      await tableWorkspace(pack, nodes, edges);
      open();
      fireEvent.click(within(grid()).getAllByRole('link')[1] as HTMLElement);
      await pause(80);
      type('nothing holds this');
      expect(count()).toBe('0 of 2 loaded rows');
      expect(region().querySelector('.table-drill-bar')).not.toBeNull();
      expect(region().querySelector('.table-no-match')?.textContent).toContain('No rows match the search and filters.');
    });
  });
});
