import { act, fireEvent, screen, within } from '@testing-library/react';
import type { GraphEdge, ReadRefsResponse } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiResult } from '../api/client.js';
import { maskSwitchOf } from '../mask/mask-switch.js';
import type { Platform } from '../workspace/key-spec.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { PACKS, packEdge, packNode, packOf, type Pack, type PackName } from './table-kit.js';
import { loadGraph } from '../workspace/context-menu-kit.js';
import { frames, open, press, settle, tableWorkspace } from './table-workspace-kit.js';

/** The pack with the second type's first key property filterable, and a time on the relationships that end or start at it. */
function withFilters(pack: Pack): Pack {
  const [first, second] = pack.types;
  const row = (from: string, to: string) => ({ type: 'link-a', from, to, aggregate: false, observedAt: 'seen', filterable: [], sortable: [], evidence: [], properties: [], stableIdProperty: null });
  const entityTypes = pack.profile.entityTypes.map((entry) => (entry.type === second.type ? { ...entry, filterable: [second.keys[0] ?? ''], pii: [] } : entry));
  return { ...pack, profile: { ...pack.profile, entityTypes, relationshipTypes: [row(first.type, second.type), row(second.type, second.type)] } };
}

/** a has a link out, a link in, a link to itself and an aggregate; b and c have one between them; d has none. */
async function workspace(name: PackName, platform: Platform = 'mac', answers: Parameters<typeof tableWorkspace>[3] = {}, filterable = false) {
  const given = packOf(name);
  const pack = filterable ? withFilters(given) : given;
  const [first, second] = pack.types;
  const [a, b, c, d] = [packNode('a', first.type), packNode('b', second.type), packNode('c', second.type), packNode('d', first.type)];
  const many = packEdge('many', a, c);
  const aggregate = { ...many, ref: { sourceId: 'a', aggregate: { type: many.type, from: a.ref, to: c.ref } }, memberCount: { value: 3, quality: 'exact' as const } } as GraphEdge;
  const seen = filterable ? '2000-01-01T00:00:00Z' : undefined;
  const links: GraphEdge[] = [packEdge('out', a, b, seen), packEdge('other', b, c, seen), packEdge('in', c, a), packEdge('self', a, a), aggregate];
  const shown = await tableWorkspace(pack, [a, b, c, d], links, answers, platform);
  open();
  return { ...shown, nodes: [a, b, c, d], links, keys: [a, b, c, d].map((node) => elementKey(node.ref)), linkKeys: links.map((link) => edgeKey(link.ref)) };
}

const region = (): HTMLElement => screen.getByRole('region', { name: 'Table' });
const rows = (): HTMLElement[] => within(screen.getByRole('grid')).queryAllByRole('row').slice(1);
const row = (at: number): HTMLElement => {
  const found = rows()[at];
  if (found === undefined) throw new Error(`no row ${at}`);
  return found;
};
const listed = (): (string | undefined)[] => rows().map((one) => one.dataset.item);
const cell = (at: number, column: number): HTMLElement => row(at).querySelector<HTMLElement>(`[data-column="${column}"]`) as HTMLElement;
const link = (at: number, column = 0): HTMLElement => within(cell(at, column)).getByRole('link');
const tab = (name: RegExp): void => void fireEvent.click(within(region()).getByRole('tab', { name }));
const selectedTab = (): string => within(region()).getByRole('tab', { selected: true }).textContent ?? '';
const said = (): string => (within(region()).getAllByRole('status')[0]?.textContent ?? '').trimEnd();
const status = (): string => document.querySelector('.table-synced')?.textContent ?? '';
const drillBarText = (): string | undefined => document.querySelector('.table-drill-bar .table-bar-sentence')?.textContent ?? undefined;
const goneText = (): string | undefined => document.querySelector('.table-gone-bar .table-bar-sentence')?.textContent ?? undefined;
const button = (name: string): HTMLElement => within(region()).getByRole('button', { name });
const menu = (): HTMLElement | null => screen.queryByRole('menu');
const items = (): string[] => within(screen.getByRole('menu')).getAllByRole('menuitem').map((item) => item.textContent ?? '');
const choose = async (name: RegExp): Promise<void> => {
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name }));
  await frames();
};
const focusedItem = (): string | undefined => (document.activeElement as HTMLElement | null)?.dataset.item;
const drill = async (at = 0): Promise<void> => {
  fireEvent.click(link(at));
  await frames();
};

/** What the panels read for a selected entity, however it was selected. */
const SELECTION_READS = ['getEntity', 'previewExpansion', 'derivedNeighbors'];

// the canvas is moved two animation frames after it is asked, which a wait on the wall clock misses on a loaded machine
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe.each(PACKS)('the drill of the table, on the %s pack', (pack) => {
  describe('the ends of a relationship', () => {
    it('draws From and To as links, and says where each leads on hover and on focus of its cell', async () => {
      await workspace(pack);
      tab(/^Relationships/);
      expect(link(0, 1).textContent).toBe('Title a');
      expect(link(0, 2).textContent).toBe('Title b');
      fireEvent.mouseEnter(link(0, 2));
      expect(screen.getByRole('tooltip').textContent).toBe('Open Title b in Entities');
      fireEvent.mouseLeave(link(0, 2));
      expect(screen.queryByRole('tooltip')).toBeNull();
      act(() => cell(0, 1).focus());
      expect(screen.getByRole('tooltip').textContent).toBe('Open Title a in Entities');
      fireEvent.keyDown(cell(0, 1), { key: 'Escape' });
      expect(screen.queryByRole('tooltip')).toBeNull();
    });

    it.each(['pointer', 'Enter'])('opens an end by %s: Entities, the end alone selected, its row focused, the canvas centred on it, said once, nothing asked', async (how) => {
      const { state, keys, linkKeys, renderers, calls } = await workspace(pack);
      tab(/^Relationships/);
      press(state, (current) => current.presentation.select([linkKeys[0] ?? '', linkKeys[1] ?? '']));
      const before = [...calls];
      if (how === 'pointer') fireEvent.click(link(0, 2));
      else {
        act(() => cell(0, 2).focus());
        fireEvent.keyDown(cell(0, 2), { key: 'Enter' });
      }
      await frames();
      expect(selectedTab()).toBe('Entities 4');
      expect([...state.presentation.view.getState().selection]).toEqual([keys[1]]);
      expect(focusedItem()).toBe(keys[1]);
      expect(said()).toBe('Title b selected. 1 selected.');
      expect(renderers.flatMap((renderer) => renderer.pans)).toHaveLength(1);
      // what the selection itself reads is the only request
      expect(calls.slice(before.length).filter((name) => !SELECTION_READS.includes(name))).toEqual([]);
    });

    it.each([false, true])('centres an opened end that is already in view, which the drill and Back leave where it is (reduced motion: %s)', async (reduced) => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduced && query.includes('reduce'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
      const { renderers } = await workspace(pack);
      // a canvas with room round every item the stand-in draws, so that each is in view
      const region = document.querySelector('.canvas-region') as HTMLElement;
      vi.spyOn(region, 'getBoundingClientRect').mockReturnValue({ left: -5000, top: -5000, right: 5000, bottom: 5000 } as DOMRect);
      const pans = () => renderers.flatMap((renderer) => renderer.pans);
      await drill(1);
      fireEvent.click(button('Back to Title b in Entities'));
      await frames();
      expect(pans()).toEqual([]);
      tab(/^Relationships/);
      fireEvent.click(link(0, 2));
      await frames();
      expect(pans()).toHaveLength(1);
      expect(pans()[0]?.animate).toBe(!reduced);
      vi.unstubAllGlobals();
    });

    it('says the step also where the end was the selection already', async () => {
      const { state, keys } = await workspace(pack);
      press(state, (current) => current.presentation.select([keys[1] ?? '']));
      tab(/^Relationships/);
      fireEvent.click(link(0, 2));
      await frames();
      expect(said()).toBe('Title b selected. 1 selected.');
    });

    it('keeps a click with Shift or ⌘ on a name a selection', async () => {
      const { state, linkKeys } = await workspace(pack);
      tab(/^Relationships/);
      fireEvent.click(link(0, 2), { metaKey: true });
      fireEvent.click(link(1, 1), { shiftKey: true });
      expect([...state.presentation.view.getState().selection]).toEqual([linkKeys[0], linkKeys[1]]);
      expect(selectedTab()).toBe('Relationships 5');
    });

    it('leaves a collapsed group closed and goes to its card', async () => {
      const { state, keys, renderers } = await workspace(pack);
      press(state, (current) => current.presentation.setGroups([{ id: 'g1', by: 'entityType', members: [keys[1] ?? '', keys[2] ?? ''], collapsed: true }]));
      await frames();
      tab(/^Relationships/);
      const asked: (string | undefined)[] = [];
      for (const renderer of renderers) {
        const box = renderer.boxOf.bind(renderer);
        vi.spyOn(renderer, 'boxOf').mockImplementation((key) => (asked.push(key), box(key)));
      }
      fireEvent.click(link(0, 2));
      await frames();
      expect(asked).toEqual(['group:g1']);
      expect(state.presentation.view.getState().groups[0]?.collapsed).toBe(true);
      expect(focusedItem()).toBe(keys[1]);
    });
  });

  describe('the row menus', () => {
    it.each([
      ['a right-click', (target: HTMLElement) => void fireEvent.contextMenu(target, { clientX: 40, clientY: 50 })],
      ['Shift+F10', (target: HTMLElement) => void fireEvent.keyDown(target, { key: 'F10', shiftKey: true })],
      ['the Menu key', (target: HTMLElement) => void fireEvent.keyDown(target, { key: 'ContextMenu' })],
    ])('opens on %s, selects an unselected row, heads the menu with the type and focuses the first item', async (_, ask) => {
      const { state, linkKeys } = await workspace(pack);
      tab(/^Relationships/);
      act(() => row(0).focus());
      ask(row(0));
      await frames();
      expect([...state.presentation.view.getState().selection]).toEqual([linkKeys[0]]);
      expect(within(screen.getByRole('menu')).getByText('link-a')).toBeTruthy();
      expect(screen.getByRole('menu', { name: 'link-a' })).toBeTruthy();
      expect(items()).toEqual(['Open Title a (From)', 'Open Title b (To)', 'Inspect↵', 'Why is this relationship here?', 'View supporting records', 'Copy ID⌘C']);
      expect(document.activeElement?.textContent).toBe('Open Title a (From)');
      expect(within(screen.getByRole('menu')).getAllByRole('separator')).toHaveLength(3);
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await frames();
      expect(menu()).toBeNull();
      expect(document.activeElement).toBe(row(0));
      expect([...state.presentation.view.getState().selection]).toEqual([linkKeys[0]]);
    });

    it('opens again where the row is right-clicked again', async () => {
      const { state } = await workspace(pack);
      fireEvent.contextMenu(row(0), { clientX: 10, clientY: 20 });
      fireEvent.contextMenu(row(0), { clientX: 30, clientY: 40 });
      await frames();
      expect(state.presentation.view.getState().openMenu).toMatchObject({ x: 30, y: 40 });
    });

    it('opens from a Ctrl-click on macOS, which the browser answers with the menu event, and selects once', async () => {
      const { state, keys } = await workspace(pack);
      fireEvent.mouseDown(row(1), { ctrlKey: true });
      fireEvent.contextMenu(row(1), { ctrlKey: true });
      fireEvent.click(row(1), { ctrlKey: true });
      await frames();
      expect(menu()).not.toBeNull();
      expect([...state.presentation.view.getState().selection]).toEqual([keys[1]]);
    });

    it('keeps a selection of several on a selected row, whose menu is about the selection and inspects the row pressed', async () => {
      const { state, linkKeys } = await workspace(pack);
      tab(/^Relationships/);
      press(state, (current) => current.presentation.select([linkKeys[0] ?? '', linkKeys[1] ?? '']));
      fireEvent.contextMenu(row(1));
      await frames();
      expect(screen.getByRole('menu', { name: '2 selected' })).toBeTruthy();
      expect(items()[0]).toBe('Inspect link-a from Title b to Title c↵');
      expect(items().filter((item) => item.startsWith('Open '))).toEqual([]);
      expect(state.presentation.view.getState().selection.size).toBe(2);
      await choose(/^Inspect link-a/);
      expect([...state.presentation.view.getState().selection]).toEqual([linkKeys[1]]);
    });

    it('opens the one entity of a relationship with itself from either item', async () => {
      const { keys } = await workspace(pack);
      tab(/^Relationships/);
      fireEvent.contextMenu(row(3));
      await frames();
      expect(items().slice(0, 2)).toEqual(['Open Title a (From)', 'Open Title a (To)']);
      await choose(/\(From\)/);
      expect(focusedItem()).toBe(keys[0]);
    });

    it.each([
      ['Entities', 0],
      ['Relationships', 0],
    ])('inspects the row from the %s menu, and the panel keeps the focus', async (name) => {
      const { state } = await workspace(pack);
      tab(new RegExp(`^${name}`));
      fireEvent.contextMenu(row(0));
      await frames();
      await choose(/^Inspect/);
      expect(menu()).toBeNull();
      expect(state.presentation.view.getState().selection.size).toBe(1);
      expect(document.activeElement?.closest('[role="complementary"], aside')).not.toBeNull();
    });

    it('heads the entity menu with the name and narrows from its item', async () => {
      const { keys, linkKeys } = await workspace(pack);
      fireEvent.contextMenu(row(1));
      await frames();
      expect(screen.getByRole('menu', { name: 'Title b' })).toBeTruthy();
      expect(items()).toEqual(['Show relationships', 'Inspect↵', 'ExpandE', 'PinP', 'Hide⌫', 'Show only these', 'Copy ID⌘C']);
      await choose(/Show relationships/);
      expect(selectedTab()).toBe('Relationships 5');
      expect(listed()).toEqual([linkKeys[0], linkKeys[1]]);
      expect(focusedItem()).toBe(linkKeys[0]);
      expect(drillBarText()).toBe('Relationships of Title b · 2 of 5 loaded relationships');
      expect(keys).toHaveLength(4);
    });

    it('closes when its row leaves the list', async () => {
      const { state, keys } = await workspace(pack);
      tab(/^Relationships/);
      fireEvent.contextMenu(row(0));
      await frames();
      press(state, (current) => current.hide([keys[1] ?? '']));
      expect(menu()).toBeNull();
    });
  });

  describe('the drill from an entity', () => {
    it('draws each name as a link, with the tip, and a click elsewhere on the row only selects', async () => {
      const { state } = await workspace(pack);
      expect(link(0).textContent).toBe('Title a');
      fireEvent.mouseEnter(link(0));
      expect(screen.getByRole('tooltip').textContent).toBe('Show relationships of Title a');
      fireEvent.click(cell(0, 1));
      expect(selectedTab()).toBe('Entities 4');
      expect(state.presentation.view.getState().tableDrill).toBeUndefined();
    });

    it('lists the entity’s relationships once each, selects it, says so once and asks nothing', async () => {
      const { state, keys, linkKeys, calls, renderers } = await workspace(pack);
      const before = [...calls];
      const drawn = (): number => renderers.at(-1)?.scenes.at(-1)?.relationships.length ?? 0;
      const lines = drawn();
      act(() => cell(0, 0).focus());
      fireEvent.keyDown(cell(0, 0), { key: 'Enter' });
      await frames();
      expect(listed()).toEqual([linkKeys[0], linkKeys[2], linkKeys[3], linkKeys[4]]);
      expect(drillBarText()).toBe('Relationships of Title a · 4 of 5 loaded relationships');
      expect(button('Back to Title a in Entities')).toBeTruthy();
      expect(button('Show all relationships').textContent).toBe('Show all relationships ×');
      expect(button('Back to Title a in Entities').textContent).toBe('← Back to Title a in Entities');
      expect([...state.presentation.view.getState().selection]).toEqual([keys[0]]);
      expect(status()).toBe('1 selected · 1 not listed');
      expect(focusedItem()).toBe(linkKeys[0]);
      expect(said()).toBe('Relationships of Title a: 4 of 5 loaded relationships.');
      expect(drawn()).toBe(lines);
      expect(calls.slice(before.length).filter((name) => !SELECTION_READS.includes(name))).toEqual([]);
    });

    it('goes back to the entity’s row and keeps the narrowing', async () => {
      const { state, keys } = await workspace(pack);
      await drill(1);
      fireEvent.click(button('Back to Title b in Entities'));
      await frames();
      expect(selectedTab()).toBe('Entities 4');
      expect(focusedItem()).toBe(keys[1]);
      expect(said()).toBe('Title b selected. 1 selected.');
      expect([...state.presentation.view.getState().selection]).toEqual([keys[1]]);
      tab(/^Relationships/);
      expect(rows()).toHaveLength(2);
    });

    it('lists all again on Show all, leaving the selection, with the focus on the first row', async () => {
      const { state, keys, linkKeys } = await workspace(pack);
      await drill(1);
      fireEvent.click(button('Show all relationships'));
      await frames();
      expect(listed()).toEqual(linkKeys);
      expect(drillBarText()).toBeUndefined();
      expect([...state.presentation.view.getState().selection]).toEqual([keys[1]]);
      expect(focusedItem()).toBe(linkKeys[0]);
      expect(said()).toBe('All 5 loaded relationships listed.');
    });

    it('says so under the headings for an entity with no relationship, with the focus on Back', async () => {
      await workspace(pack);
      await drill(3);
      expect(drillBarText()).toBe('Relationships of Title d · 0 of 5 loaded relationships');
      expect(rows()).toHaveLength(0);
      expect(document.querySelector('.table-empty')?.textContent).toBe('No loaded relationship of Title d is shown.');
      expect(within(region()).getAllByRole('columnheader').length).toBeGreaterThan(3);
      expect(document.activeElement).toBe(button('Back to Title d in Entities'));
      expect(said()).toBe('Relationships of Title d: 0 of 5 loaded relationships.');
    });
  });

  describe('what ends or keeps a narrowing', () => {
    it.each([
      ['hidden', (state: Awaited<ReturnType<typeof workspace>>['state'], key: string) => state.hide([key])],
      ['filtered by its type', (state: Awaited<ReturnType<typeof workspace>>['state']) => state.setEntityTypeOff(packOf(pack).types[1].type, true)],
      ['outside a neighborhood focus', (state: Awaited<ReturnType<typeof workspace>>['state'], _: string, away: string) => state.focusOn(away)],
      ['outside the time window', (state: Awaited<ReturnType<typeof workspace>>['state']) => state.setTimeWindow({ days: 7 })],
      ['filtered by a property', (state: Awaited<ReturnType<typeof workspace>>['state']) => state.setPropertyCondition({ on: 'entity', type: packOf(pack).types[1].type, property: packOf(pack).types[1].keys[0] ?? '' }, { on: 'entity', type: packOf(pack).types[1].type, property: packOf(pack).types[1].keys[0] ?? '', kind: 'text', op: 'in', values: ['nothing has this'] })],
    ])('ends when the entity is %s: all rows, the bar that says so, said once', async (_, cause) => {
      const { state, keys } = await workspace(pack, 'mac', {}, true);
      await drill(1);
      press(state, (current) => cause(current, keys[1] ?? '', keys[3] ?? ''));
      await frames();
      const total = rows().length;
      const words = total === 0 ? 'Title b is no longer shown, so the table is no longer narrowed to it.' : `Title b is no longer shown, so the table lists ${total === 1 ? 'the 1 loaded relationship' : `all ${total} loaded relationships`} again.`;
      expect(drillBarText()).toBeUndefined();
      expect(goneText()).toBe(words);
      expect(said()).toBe(words);
      expect(state.presentation.view.getState().tableDrill?.gone).toBe(true);
    });

    it('moves the focus to the first row only when the focused row left, and Dismiss does the same silently', async () => {
      const { state, keys, linkKeys } = await workspace(pack);
      await drill(1);
      act(() => row(1).focus());
      press(state, (current) => current.hide([keys[1] ?? '']));
      await frames();
      expect(listed()).toEqual([linkKeys[2], linkKeys[3], linkKeys[4]]);
      expect(focusedItem()).toBe(linkKeys[2]);
      const heard = said();
      act(() => row(2).focus());
      fireEvent.click(button('Dismiss the note about the entity'));
      await frames();
      expect(goneText()).toBeUndefined();
      expect(focusedItem()).toBe(linkKeys[2]);
      expect(said()).toBe(heard);
      expect(state.presentation.view.getState().tableDrill).toBeUndefined();
    });

    it('leaves the focus on a row that stays', async () => {
      const { state, keys, linkKeys } = await workspace(pack);
      await drill(0);
      act(() => row(1).focus());
      press(state, (current) => current.hide([keys[1] ?? '']));
      await frames();
      expect(drillBarText()).toBe('Relationships of Title a · 3 of 3 loaded relationships');
      act(() => row(1).focus());
      expect(focusedItem()).toBe(linkKeys[3]);
      press(state, (current) => current.hide([keys[0] ?? '']));
      await frames();
      expect(goneText()).toContain('Title a is no longer shown');
    });

    it('ends while the drawer is closed, and says so when it opens', async () => {
      const { state, keys } = await workspace(pack);
      await drill(1);
      fireEvent.click(button('Close table'));
      press(state, (current) => current.hide([keys[1] ?? '']));
      press(state, (current) => current.presentation.showAllHidden());
      open();
      await frames();
      expect(goneText()).toContain('Title b is no longer shown');
      expect(rows()).toHaveLength(5);
    });

    it('is kept across tabs, a closed drawer and a collapsed group, and replaced by another drill', async () => {
      const { state, keys } = await workspace(pack);
      await drill(1);
      tab(/^Entities/);
      tab(/^Relationships/);
      fireEvent.click(button('Close table'));
      open();
      expect(rows()).toHaveLength(2);
      press(state, (current) => current.presentation.setGroups([{ id: 'g1', by: 'entityType', members: [keys[1] ?? '', keys[2] ?? ''], collapsed: true }]));
      await frames();
      expect(drillBarText()).toContain('Title b · 2 of 5');
      tab(/^Entities/);
      await drill(2);
      expect(drillBarText()).toContain('Title c · 3 of 5');
    });

    it('follows what is shown: a relationship of the entity that is loaded, and one whose other end is hidden', async () => {
      const { state, keys, nodes, links, linkKeys } = await workspace(pack);
      await drill(1);
      press(state, (current) => current.hide([keys[2] ?? '']));
      expect(listed()).toEqual([linkKeys[0]]);
      expect(drillBarText()).toBe('Relationships of Title b · 1 of 2 loaded relationships');
      press(state, (current) => current.presentation.showAllHidden());
      const added = packEdge('new', nodes[3] ?? packNode('d', ''), nodes[1] ?? packNode('b', ''));
      press(state, (current) => loadGraph(current, nodes, [...links, added]));
      expect(listed()).toEqual([linkKeys[0], linkKeys[1], edgeKey(added.ref)]);
      expect(drillBarText()).toBe('Relationships of Title b · 3 of 6 loaded relationships');
    });

    it('holds through the read with masking and names the entity as masked, never as it was', async () => {
      const answers: ((answer: ApiResult<ReadRefsResponse>) => void)[] = [];
      const { state, client, nodes, links } = await workspace(pack, 'mac', { readRefs: () => new Promise((resolve) => answers.push(resolve)) });
      await drill(1);
      await act(async () => maskSwitchOf(state, client).turn(true));
      expect(drillBarText()).toBeUndefined();
      expect(goneText()).toBeUndefined();
      expect(region().textContent).not.toContain('Title b');
      const missing = { entities: [], edges: [] };
      const masked = nodes.map((node) => ({ ...node, display: { ...node.display, title: `••• ${node.ref.stableId}` } }));
      await act(async () => answers.at(-1)?.({ ok: true, value: { nodes: masked, edges: [], missing } }));
      await settle();
      await act(async () => answers.at(-1)?.({ ok: true, value: { nodes: [], edges: links, missing } }));
      await settle();
      await act(async () => answers.at(-1)?.({ ok: true, value: { nodes: [], edges: [], missing } }));
      await settle();
      expect(state.rereading.getState()).toBe(false);
      expect(drillBarText()).toBe('Relationships of ••• b · 2 of 5 loaded relationships');
      expect(document.body.textContent).not.toContain('Title b');
    });

    it('ends when the entity is no longer loaded, and keeps the name it was shown with', async () => {
      const { state, nodes, links } = await workspace(pack);
      await drill(3);
      press(state, (current) => loadGraph(current, nodes.slice(0, 3), links));
      await frames();
      expect(goneText()).toBe('Title d is no longer shown, so the table lists all 5 loaded relationships again.');
    });

    it('names no entity that is gone after the read with masking', async () => {
      const answers: ((answer: ApiResult<ReadRefsResponse>) => void)[] = [];
      const { state, client, nodes, links } = await workspace(pack, 'mac', { readRefs: () => new Promise((resolve) => answers.push(resolve)) });
      await drill(3);
      await act(async () => maskSwitchOf(state, client).turn(true));
      const missing = { entities: [], edges: [] };
      await act(async () => answers.at(-1)?.({ ok: true, value: { nodes: nodes.slice(0, 3), edges: [], missing: { entities: nodes.slice(3).map((node) => node.ref), edges: [] } } }));
      await settle();
      for (const edges of [links, []]) {
        await act(async () => answers.at(-1)?.({ ok: true, value: { nodes: [], edges, missing } }));
        await settle();
      }
      await frames();
      expect(goneText()).toBe('The entity is no longer shown, so the table lists all 5 loaded relationships again.');
      expect(document.body.textContent).not.toContain('Title d');
    });

    it('keeps the narrowing while the read with masking has failed', async () => {
      const { state, client } = await workspace(pack, 'mac', { readRefs: async () => ({ ok: false as const, failure: { code: 'SOURCE_BUSY' as const, message: 'x', retryable: true, traceId: 'tr-9' } }) });
      await drill(1);
      await act(async () => maskSwitchOf(state, client).turn(true));
      await settle();
      expect(screen.getByRole('group', { name: 'Reading again failed' })).toBeTruthy();
      expect(drillBarText()).toBeUndefined();
      expect(goneText()).toBeUndefined();
      expect(state.presentation.view.getState().tableDrill).toMatchObject({ gone: false });
    });

    it('stands the drill bar above the note of a relationship with no evidence panel, and the headings', async () => {
      const { evidence } = await workspace(pack);
      vi.spyOn(evidence, 'open').mockReturnValue(false);
      await drill(1);
      fireEvent.click(within(row(0)).getByRole('button', { name: /^Inspect / }));
      await frames();
      expect(drillBarText()).toContain('2 of 5');
      expect([...region().children].map((child) => child.classList[0]).filter((name) => name !== 'visually-hidden')).toEqual(['table-tabs', 'table-bar', 'table-note-bar', 'table-body']);
    });

    it('shows the full name only for a name that is cut', async () => {
      await workspace(pack);
      await drill(1);
      const name = document.querySelector('.table-drill-bar .table-bar-name') as HTMLElement;
      fireEvent.mouseEnter(name);
      expect(screen.queryByRole('tooltip')).toBeNull();
      act(() => name.setAttribute('data-cut', ''));
      fireEvent.mouseEnter(name);
      expect(screen.getByRole('tooltip').textContent).toBe('Title b');
    });

    it('carries nothing into another investigation', async () => {
      const { state } = await workspace(pack);
      await drill(1);
      press(state, (current) => current.bindSource('b'));
      expect(state.presentation.view.getState().tableDrill).toBeUndefined();
    });

  });
});
