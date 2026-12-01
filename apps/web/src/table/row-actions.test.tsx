import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { notReadEdge, notReadNode, placeholderEdge, placeholderNode } from '../draft/unmapped.js';
import { edgeKey, elementKey } from '../state/keys.js';
import type { Platform } from '../workspace/key-spec.js';
import { PACKS, packEdge, packNode, packOf, type PackName } from './table-kit.js';
import { found, frames, open, press, rowAt as row, tableWorkspace } from './table-workspace-kit.js';
import { cannotExpandText } from '../workspace/expand-copy.js';

async function workspace(name: PackName, platform: Platform = 'mac', linked = false, answers: Partial<ApiClient> = {}) {
  const given = packOf(name);
  const pack = linked ? { ...given, profile: { ...given.profile, relationshipTypes: [{ type: 'link-a', from: given.types[0].type, to: given.types[1].type, aggregate: false, observedAt: null, stableIdProperty: 'id', filterable: [], sortable: [], evidence: [], properties: ['id'], recordLink: true }] } } : given;
  const [first, second] = pack.types;
  const [a, b, c] = [packNode('a', first.type), packNode('b', second.type), packNode('c', second.type)];
  const links = [packEdge('out', a, b), packEdge('other', b, c)];
  const shown = await tableWorkspace(pack, [a, b, c], links, answers, platform, true);
  open();
  return { ...shown, keys: [a, b, c].map((node) => elementKey(node.ref)), linkKeys: links.map((link) => edgeKey(link.ref)) };
}

const region = (): HTMLElement => screen.getByRole('region', { name: 'Table' });
const tab = (name: RegExp): void => void fireEvent.click(within(region()).getByRole('tab', { name }));
const menuAt = async (at: number): Promise<void> => {
  fireEvent.contextMenu(row(at));
  await frames();
};
const menu = (): HTMLElement => screen.getByRole('menu');
const reads = (): string[] => [...menu().querySelectorAll('[role="menuitem"], [role="separator"]')].map((part) => (part.getAttribute('role') === 'separator' ? '—' : (part.textContent ?? '')));
const item = (name: RegExp): HTMLElement => within(menu()).getByRole('menuitem', { name });
const disabled = (name: RegExp): boolean => item(name).getAttribute('aria-disabled') === 'true';
const choose = async (name: RegExp): Promise<void> => {
  fireEvent.click(item(name));
  await frames();
};
const barButton = (name: string): HTMLElement => within(screen.getByRole('toolbar', { name: 'Selection actions' })).getByRole('button', { name });

/** What a copy says politely and as an alert, and what the box draws. */
const told = (state: ClientState): { status: string; alert: string; drawn: string } => ({
  status: state.presentation.view.getState().moveNote?.text ?? '',
  alert: document.querySelector('.copy-announcement')?.textContent ?? '',
  drawn: document.querySelector('.copy-result')?.textContent ?? '',
});
const SILENT = { status: '', alert: '', drawn: '' };

const written = (): string[] => {
  const texts: string[] = [];
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (value: string) => void texts.push(value) } });
  return texts;
};
const labels = (): string[] => [...menu().querySelectorAll('[role="menuitem"] .menu-label')].map((label) => label.textContent ?? '');
/** The ends handed to the Paths panel, read as they pass, since the panel takes them. */
const handed = (state: Awaited<ReturnType<typeof workspace>>['state']): string[] => {
  const seen: string[] = [];
  state.presentation.view.subscribe(() => {
    const ends = state.presentation.view.getState().pathsHandover;
    const text = ends === undefined ? undefined : JSON.stringify(ends);
    if (text !== undefined && !seen.includes(text)) seen.push(text);
  });
  return seen;
};
/** Each asked entity gets one new neighbor, of the first type asked, and the relationship to it. */
const expands: Partial<ApiClient> = {
  previewExpansion: async ({ sourceId, ref }) => {
    const total = { value: 1, quality: 'exact' as const, scope: 'relationships' };
    return { ok: true, value: { ref: { sourceId, ...ref }, total, byType: [], byNeighborType: [{ entityType: ref.entityType, count: total }], warnings: [], pageSize: 25, heavyOpThreshold: 500 } };
  },
  expandNeighbors: async ({ sourceId, ref, neighborTypes }) => {
    const type = neighborTypes[0] ?? ref.entityType;
    const anchor = { sourceId, ...ref };
    const neighbor = packNode(`next-${ref.stableId}`, type);
    return {
      ok: true,
      value: {
        ref: anchor,
        pageSize: 25,
        nodes: [neighbor],
        edges: [packEdge(`to-${ref.stableId}`, packNode(ref.stableId, ref.entityType), neighbor)],
        pages: neighborTypes.map((neighborType) => ({ neighborType, returned: neighborType === type ? 1 : 0, hasMore: false, matchingTotal: { value: neighborType === type ? 1 : 0, quality: 'exact' as const, scope: 'relationships' } })),
        warnings: [],
      },
    };
  },
};
const TABLE_ONLY = /^(Open .*\((From|To)\)|Inspect|Copy ID)$/;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each(PACKS)('the actions of a row, on the %s pack', (pack) => {
  describe('what each menu lists', () => {
    it('offers one entity the way in, Inspect, the bar’s actions on it, without Group or Compare', async () => {
      await workspace(pack);
      await menuAt(0);
      expect(screen.getByRole('menu', { name: 'Title a' })).toBeTruthy();
      expect(reads()).toEqual(['Show relationships', '—', 'Inspect↵', '—', 'ExpandE', 'Find paths between', 'PinP', 'Hide⌫', 'Show only these', '—', 'Copy ID⌘C']);
    });

    it('offers several the selection’s menu: how many, Inspect of the row pressed by name, then the actions', async () => {
      const { state, keys } = await workspace(pack);
      press(state, (current) => current.presentation.select([keys[0] ?? '', keys[1] ?? '']));
      await menuAt(1);
      expect(screen.getByRole('menu', { name: '2 selected' })).toBeTruthy();
      expect(reads()).toEqual(['Inspect Title b↵', '—', 'Expand', 'Find paths between', 'Compare', 'PinP', 'Hide⌫', 'Show only these', '—', 'Copy IDs⌘C']);
    });

    it('lists the same menu for a mixed selection, without Compare', async () => {
      const { state, keys, linkKeys } = await workspace(pack);
      press(state, (current) => current.presentation.select([keys[0] ?? '', linkKeys[0] ?? '']));
      await menuAt(0);
      expect(reads()).toEqual(['Inspect Title a↵', '—', 'Expand', 'Find paths between', 'PinP', 'Hide⌫', 'Show only these', '—', 'Copy IDs⌘C']);
    });

    it('names a row’s menu about itself alone when the selection does not hold it', async () => {
      const { state, keys } = await workspace(pack);
      press(state, (current) => current.presentation.select([keys[0] ?? '', keys[1] ?? '']));
      await menuAt(2);
      expect(screen.getByRole('menu', { name: 'Title c' })).toBeTruthy();
      expect([...state.presentation.view.getState().selection]).toEqual([keys[2]]);
    });

    it('offers one relationship the ways to its ends, Inspect and the canvas’s own relationship items, with Enter only on Inspect', async () => {
      const { menus } = await workspace(pack);
      tab(/^Relationships/);
      await menuAt(0);
      expect(reads()).toEqual(['Open Title a (From)', 'Open Title b (To)', '—', 'Inspect↵', '—', 'Why is this relationship here?', 'View supporting records', '—', 'Find paths between endpoints', '—', 'Copy ID⌘C']);
      // the canvas keeps its own Enter on the item
      expect(menus.view.getState().get('relationship')?.find((entry) => entry.id === 'why-this-relationship')?.hint).toBe('↵');
    });

    it('reads a relationship’s items from the canvas’s registrations, so a new one stands in both', async () => {
      const { menus } = await workspace(pack);
      tab(/^Relationships/);
      act(() => void menus.register('relationship', { id: 'added', label: 'Added to the canvas', icon: null, group: 40, order: 5, run: () => undefined }));
      act(() => void menus.register('relationship', { id: 'stand', label: 'A stand-in', icon: null, group: 40, order: 6, devOnly: true, run: () => undefined }));
      await menuAt(0);
      expect(reads().slice(-2)).toEqual(['Added to the canvas', 'Copy ID⌘C']);
      expect(reads()).not.toContain('A stand-in');
    });
  });

  describe('a relationship row beside the canvas’s relationship menu', () => {
    const openOnCanvas = async (state: Awaited<ReturnType<typeof workspace>>['state'], key: string): Promise<void> => {
      press(state, (current) => {
        current.presentation.select([key]);
        current.presentation.setOpenMenu({ kind: 'relationship', key, x: 10, y: 10 });
      });
      await frames();
    };

    it.each([
      ['with a record link', true],
      ['without one', false],
    ])('lists the same items in the same order and words, %s', async (_, linked) => {
      const { state, linkKeys } = await workspace(pack, 'mac', linked);
      tab(/^Relationships/);
      await menuAt(0);
      const inTable = labels().filter((label) => !TABLE_ONLY.test(label));
      expect(menu().querySelector('.menu-icon, .icon')).toBeNull();
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await openOnCanvas(state, linkKeys[0] ?? '');
      expect(inTable).toEqual(labels());
      expect(inTable.includes('Open source record')).toBe(linked);
    });

    it.each(['Why is this relationship here?', 'View supporting records', 'Find paths between endpoints', 'Open source record'])('does with %s from the row what the canvas does, and asks the source for the same', async (name) => {
      const outcome = async (from: 'row' | 'canvas') => {
        const { state, linkKeys, requests, evidence } = await workspace(pack, 'mac', true);
        tab(/^Relationships/);
        press(state, (current) => current.presentation.select([linkKeys[0] ?? '']));
        await frames();
        const before = requests.length;
        const ends = handed(state);
        if (from === 'row') await menuAt(0);
        else await openOnCanvas(state, linkKeys[0] ?? '');
        await choose(new RegExp(`^${name.replace('?', '\\?')}`));
        const view = state.presentation.view.getState();
        const result = { evidence: evidence.target.getState(), paths: view.pathsOpen, ends, selection: [...view.selection], requests: requests.slice(before) };
        document.body.innerHTML = '';
        return result;
      };
      const byRow = await outcome('row');
      expect(byRow).toEqual(await outcome('canvas'));
      if (name.startsWith('Find paths')) expect(byRow.ends.join()).toMatch(/"a".*"b"|\\"a\\".*\\"b\\"/);
      else expect(byRow.evidence).toBeDefined();
    });

    it('offers neither evidence item nor the record link on a relationship that is no longer mapped, as the canvas does not', async () => {
      const given = packOf(pack);
      const [a, b] = [packNode('a', given.types[0].type), packNode('b', given.types[1].type)];
      const lost = placeholderEdge('a', { t: 'link-a', id: 'lost', from: { t: a.ref.entityType, id: 'a' }, to: { t: b.ref.entityType, id: 'b' } });
      const { state } = await tableWorkspace(given, [a, b], [lost], {}, 'mac', true);
      open();
      tab(/^Relationships/);
      await menuAt(0);
      const inTable = labels().filter((label) => !TABLE_ONLY.test(label));
      expect(inTable).not.toContain('Why is this relationship here?');
      expect(inTable).not.toContain('View supporting records');
      expect(inTable).not.toContain('Open source record');
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await openOnCanvas(state, edgeKey(lost.ref));
      expect(inTable).toEqual(labels());
    });
  });

  describe.each(['repointed', 'removed'] as const)('on an investigation whose source was %s', (sourceState) => {
    const record = { title: 'T', caseRef: null, status: 'open' as const, readOnly: true, version: 1, save: { kind: 'unsaved' as const }, startingEntity: null };
    /** The table of an investigation whose source changed: its saved items stand as the open flow leaves them, drawn from the saved layout and never read. */
    const changedWorkspace = async () => {
      const given = packOf(pack);
      const [first, second] = given.types;
      const nodes = [first, second].map((type, at) => notReadNode('a', { t: type.type, id: ['a', 'b'][at] ?? '' }));
      const link = notReadEdge('a', { t: 'link-a', id: 'saved', from: { t: first.type, id: 'a' }, to: { t: second.type, id: 'b' } });
      const shown = await tableWorkspace(given, nodes, [link], {}, 'mac', true);
      press(shown.state, (current) => current.describeInvestigation({ ...record, sourceState }));
      open();
      return { ...shown, link: edgeKey(link.ref) };
    };

    it('offers no Inspect in a relationship row’s menu, as the canvas offers no evidence', async () => {
      await changedWorkspace();
      tab(/^Relationships/);
      await menuAt(0);
      expect(reads()).toEqual([expect.stringMatching(/^Open .*\(From\)$/), expect.stringMatching(/^Open .*\(To\)$/), '—', 'Copy ID⌘C']);
    });

    it('heads the canvas’s relationship menu and lists nothing under it, and Escape closes it', async () => {
      const { state, link } = await changedWorkspace();
      press(state, (current) => {
        current.presentation.select([link]);
        current.presentation.setOpenMenu({ kind: 'relationship', key: link, x: 10, y: 10 });
      });
      await frames();
      expect(screen.getByRole('menu', { name: 'Saved relationship' }).textContent).toBe('Saved relationshipSaved layout · not read');
      expect(within(menu()).queryAllByRole('menuitem')).toEqual([]);
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('offers neither Find paths between in an entity row’s menu, and keeps Expand greyed', async () => {
      await changedWorkspace();
      await menuAt(0);
      expect(reads()).toEqual(['Show relationships', '—', 'Inspect↵', '—', 'ExpandE', 'PinP', 'Hide⌫', 'Show only these', '—', 'Copy ID⌘C']);
      expect(disabled(/^Expand/)).toBe(true);
    });

    it('offers neither Expand nor Find paths between in the menu of several entities', async () => {
      const { state } = await changedWorkspace();
      press(state, (current) => current.presentation.select(current.loadedGraph().nodes.map((node) => elementKey(node.ref))));
      await menuAt(0);
      expect(reads()).toEqual([expect.stringMatching(/^Inspect /), '—', 'Compare', 'PinP', 'Hide⌫', 'Show only these', '—', 'Copy IDs⌘C']);
    });

    it('draws neither Expand nor Find paths between on the selection bar', async () => {
      const { state } = await changedWorkspace();
      press(state, (current) => current.presentation.select(current.loadedGraph().nodes.map((node) => elementKey(node.ref))));
      await frames();
      expect(within(screen.getByRole('toolbar', { name: 'Selection actions' })).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Compare', 'Group', 'Pin', 'Hide', 'Show only these', 'Copy IDs', 'Clear selection']);
    });

    it('takes them off a bar already drawn when the source changes, and puts them back when it is as it was', async () => {
      const { state, keys } = await workspace(pack);
      press(state, (current) => {
        current.describeInvestigation({ ...record, readOnly: false, sourceState: 'available' });
        current.presentation.select([keys[0] ?? '', keys[1] ?? '']);
      });
      await frames();
      const drawn = (): number => ['Expand', 'Find paths between'].filter((name) => within(screen.getByRole('toolbar', { name: 'Selection actions' })).queryByRole('button', { name }) !== null).length;
      expect(drawn()).toBe(2);
      press(state, (current) => current.describeInvestigation({ ...record, sourceState }));
      expect(drawn()).toBe(0);
      press(state, (current) => current.describeInvestigation({ ...record, readOnly: false, sourceState: 'available' }));
      expect(drawn()).toBe(2);
    });

    it('greys Expand in the menus of an entity read before the change, and enables it when the source is as it was', async () => {
      const { state, keys } = await workspace(pack);
      const key = keys[0] ?? '';
      const inRow = async (): Promise<boolean> => {
        await menuAt(0);
        const greyed = disabled(/^Expand/);
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
        return greyed;
      };
      const onCanvas = async (): Promise<boolean[]> => {
        press(state, (current) => current.presentation.setOpenMenu({ kind: 'node', key, x: 10, y: 10 }));
        await frames();
        const greyed = within(menu()).getAllByRole('menuitem', { name: /^Expand/ }).map((entry) => entry.getAttribute('aria-disabled') === 'true');
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
        return greyed;
      };
      press(state, (current) => current.describeInvestigation({ ...record, sourceState }));
      expect(await inRow()).toBe(true);
      expect(await onCanvas()).toEqual([true, true, true]);
      press(state, (current) => current.describeInvestigation({ ...record, readOnly: false, sourceState: 'available' }));
      expect(await inRow()).toBe(false);
      expect(await onCanvas()).toEqual([false, false, false]);
    });

    it('takes the evidence items out of an open canvas menu of a relationship read before the change, and puts them back', async () => {
      const { state, linkKeys } = await workspace(pack, 'mac', true);
      const link = linkKeys[0] ?? '';
      press(state, (current) => {
        current.describeInvestigation({ ...record, readOnly: false, sourceState: 'available' });
        current.presentation.select([link]);
        current.presentation.setOpenMenu({ kind: 'relationship', key: link, x: 10, y: 10 });
      });
      await frames();
      const before = labels();
      expect(before).toContain('Why is this relationship here?');
      press(state, (current) => current.describeInvestigation({ ...record, sourceState }));
      expect(labels()).toEqual([]);
      press(state, (current) => current.describeInvestigation({ ...record, readOnly: false, sourceState: 'available' }));
      // a removed source drops its profile, which is read again before the record link is offered
      await frames();
      expect(labels()).toEqual(before);
    });

    it.each(['Expand', 'Find paths between'])('moves the focus on the bar from %s to the first control left when the source changes', async (name) => {
      const { state, keys } = await workspace(pack);
      press(state, (current) => {
        current.describeInvestigation({ ...record, readOnly: false, sourceState: 'available' });
        current.presentation.select([keys[0] ?? '', keys[1] ?? '']);
      });
      await frames();
      act(() => barButton(name).focus());
      press(state, (current) => current.describeInvestigation({ ...record, sourceState }));
      expect(document.activeElement).toBe(barButton('Compare'));
    });

    it('moves the focus in the inspector header from Expand to Pin when the source changes', async () => {
      const { state } = await workspace(pack);
      await menuAt(0);
      await choose(/^Inspect/);
      const header = within(screen.getByRole('complementary', { name: 'Inspector' }));
      act(() => header.getByRole('button', { name: 'Expand' }).focus());
      press(state, (current) => current.describeInvestigation({ ...record, sourceState }));
      expect(document.activeElement).toBe(header.getByRole('button', { name: /^(Pin|Unpin)/ }));
    });

    it('draws no Expand in the inspector header of an entity read before the change', async () => {
      const { state } = await workspace(pack);
      await menuAt(0);
      await choose(/^Inspect/);
      const header = (): HTMLElement => screen.getByRole('complementary', { name: 'Inspector' });
      expect(within(header()).queryByRole('button', { name: 'Expand' })).not.toBeNull();
      press(state, (current) => current.describeInvestigation({ ...record, sourceState }));
      expect(within(header()).queryByRole('button', { name: 'Expand' })).toBeNull();
      expect(within(header()).queryByRole('button', { name: /^(Pin|Unpin)/ })).not.toBeNull();
    });

    it('draws no Inspect link on a relationship row', async () => {
      await changedWorkspace();
      tab(/^Relationships/);
      expect(row(0).querySelector('.table-inspect')).toBeNull();
      expect(within(row(0)).queryByRole('button', { name: /^Inspect/ })).toBeNull();
    });

    it('offers none in the menu of several rows opened on a relationship', async () => {
      const { state, link } = await changedWorkspace();
      press(state, (current) => current.presentation.select([link, ...current.loadedGraph().nodes.map((node) => elementKey(node.ref))]));
      tab(/^Relationships/);
      await menuAt(0);
      expect(labels().filter((label) => label.startsWith('Inspect'))).toEqual([]);
      expect(reads()[0]).not.toBe('—');
    });

    it('keeps Inspect on an entity row, which opens the inspector', async () => {
      const { state } = await changedWorkspace();
      expect(row(0).querySelector('.table-inspect')).not.toBeNull();
      await menuAt(0);
      await choose(/^Inspect/);
      expect(screen.getByRole('complementary', { name: 'Inspector' })).toBeTruthy();
      expect(state.presentation.view.getState().selection.size).toBe(1);
    });

    it('selects a relationship row on Enter and says there is no evidence panel', async () => {
      const { state, link, evidence } = await changedWorkspace();
      tab(/^Relationships/);
      await frames();
      act(() => row(0).focus());
      fireEvent.keyDown(row(0), { key: 'Enter' });
      await frames();
      expect([...state.presentation.view.getState().selection]).toEqual([link]);
      expect(evidence.target.getState()).toBeUndefined();
      expect(document.querySelector('.table-note')?.textContent).toBe('The evidence panel is not offered for this relationship.');
    });

    it('brings Inspect back once the source is as it was', async () => {
      const { state } = await changedWorkspace();
      tab(/^Relationships/);
      press(state, (current) => current.describeInvestigation({ ...record, readOnly: false, sourceState: 'available' }));
      expect(row(0).querySelector('.table-inspect')).not.toBeNull();
      await menuAt(0);
      expect(labels()).toContain('Inspect');
    });
  });

  describe('the hints and states', () => {
    it('shows E only with exactly one entity selected, and Del for the hide key away from macOS', async () => {
      const { state, keys } = await workspace(pack, 'other');
      await menuAt(0);
      expect(item(/^Expand/).querySelector('.menu-hint')?.textContent).toBe('E');
      expect(item(/^Hide/).querySelector('.menu-hint')?.textContent).toBe('Del');
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      press(state, (current) => current.presentation.select([keys[0] ?? '', keys[1] ?? '']));
      await menuAt(0);
      expect(item(/^Expand/).querySelector('.menu-hint')).toBeNull();
    });

    it('disables Expand for an entity that is no longer mapped, as the entity menu does', async () => {
      const given = packOf(pack);
      const gone = placeholderNode('a', { t: given.types[0].type, id: 'gone' });
      await tableWorkspace(given, [gone, packNode('kept', given.types[0].type)], [], {}, 'mac', true);
      open();
      await menuAt(0);
      expect(disabled(/^Expand/)).toBe(true);
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await menuAt(1);
      expect(disabled(/^Expand/)).toBe(false);
    });

    it('disables Pin for a selection with no entity', async () => {
      const { state, linkKeys } = await workspace(pack);
      tab(/^Relationships/);
      press(state, (current) => current.presentation.select([linkKeys[0] ?? '', linkKeys[1] ?? '']));
      await menuAt(0);
      expect(disabled(/^Pin/)).toBe(true);
    });
  });

  describe('Hide and Pin from a row', () => {
    it.each(['Pin', 'Hide'])('does with %s what the bar does, and asks the source for the same', async (name) => {
      const outcome = async (from: 'row' | 'bar') => {
        const { state, keys, requests } = await workspace(pack);
        press(state, (current) => current.presentation.select([keys[0] ?? '', keys[1] ?? '']));
        await frames();
        const before = requests.length;
        if (from === 'row') {
          await menuAt(0);
          await choose(new RegExp(`^${name}`));
        } else {
          fireEvent.click(barButton(name));
          await frames();
        }
        const view = state.presentation.view.getState();
        const result = { pins: [...view.pins], hidden: [...view.hidden], selection: [...view.selection], requests: requests.slice(before) };
        document.body.innerHTML = '';
        return result;
      };
      const byRow = await outcome('row');
      const byBar = await outcome('bar');
      expect(byRow).toEqual(byBar);
      const keys = (await workspace(pack)).keys.slice(0, 2);
      expect(name === 'Pin' ? byRow.pins : byRow.hidden).toEqual(keys);
      expect(name === 'Pin' ? byRow.hidden : byRow.pins).toEqual([]);
    });

    it('hides the one entity of a single row, and leaves the others', async () => {
      const { state, keys } = await workspace(pack);
      await menuAt(1);
      await choose(/^Hide/);
      expect([...state.presentation.view.getState().hidden]).toEqual([keys[1]]);
      expect(screen.queryByRole('menu')).toBeNull();
    });
  });

  describe('Expand, Find paths between, Compare and the IDs from a row', () => {
    const outcomeOf = async (name: RegExp, bar: string | RegExp, from: 'row' | 'bar') => {
      const { state, keys, requests, evidence } = await workspace(pack, 'mac', false, expands);
      press(state, (current) => current.presentation.select([keys[1] ?? '', keys[2] ?? '']));
      await frames();
      const before = requests.length;
      const ends = handed(state);
      if (from === 'row') {
        await menuAt(1);
        await choose(name);
      } else {
        fireEvent.click(within(screen.getByRole('toolbar', { name: 'Selection actions' })).getByRole('button', { name: bar }));
        await frames();
      }
      const view = state.presentation.view.getState();
      const result = { selection: [...view.selection], paths: view.pathsOpen, ends, comparing: screen.queryByRole('complementary', { name: /^Compar/ })?.textContent, requests: requests.slice(before), evidence: evidence.target.getState(), nodes: state.loadedGraph().nodes.map((node) => node.ref.stableId).sort(), edges: state.loadedGraph().edges.map((edge) => `${edge.from.stableId}>${edge.to.stableId}`).sort() };
      document.body.innerHTML = '';
      return result;
    };

    it.each([
      ['Expand', /^Expand/, 'Expand'],
      ['Find paths between', /^Find paths between/, 'Find paths between'],
      ['Compare', /^Compare/, /^Compare/],
    ])('does what the bar does for %s, and asks the source for the same', async (action, name, bar) => {
      const byRow = await outcomeOf(name, bar, 'row');
      expect(byRow).toEqual(await outcomeOf(name, bar, 'bar'));
      if (action === 'Expand') {
        expect(byRow.requests.filter((request) => request.startsWith('expandNeighbors '))).toHaveLength(2);
        expect(byRow.nodes).toEqual(['a', 'b', 'c', 'next-b', 'next-c']);
        expect(byRow.edges).toEqual(['a>b', 'b>c', 'b>next-b', 'c>next-c']);
        expect(byRow.selection).toHaveLength(2);
      }
      if (action === 'Find paths between') {
        expect(byRow.paths).toBe(true);
        expect(byRow.ends.join()).toMatch(/b.*c/);
      }
      if (action === 'Compare') {
        expect(byRow.comparing).toContain('Title b');
        expect(byRow.comparing).toContain('Title c');
      }
    });

    it('shows the sentence Expand answers for what it cannot expand', async () => {
      const { actions } = await workspace(pack);
      const expand = actions.view.getState().find((action) => action.id === 'expand');
      let answer: unknown;
      act(() => void (answer = expand?.run(['not-a-reference'])));
      expect(answer).toBe(cannotExpandText(1));
    });

    it('keeps the menu open over any sentence an action answers, at its foot', async () => {
      const { actions } = await workspace(pack);
      act(() => void actions.register({ id: 'answers', label: 'Answers', icon: null, order: 90, run: () => cannotExpandText(2) }));
      await menuAt(0);
      await choose(/^Answers/);
      expect(found('.menu-foot', menu()).textContent).toBe(cannotExpandText(2));
    });

    it('keeps the menu open over the canvas’s reason where paths need two entities, and says it at the foot', async () => {
      const { state, keys, linkKeys } = await workspace(pack);
      press(state, (current) => current.presentation.select([keys[0] ?? '', linkKeys[0] ?? '']));
      await menuAt(0);
      expect(disabled(/^Find paths between/)).toBe(false);
      await choose(/^Find paths between/);
      expect(menu().querySelector('.menu-foot')?.textContent).toBe('Select two entities.');
      expect(menu().querySelector('.menu-foot')?.getAttribute('role')).toBe('status');
      expect(state.presentation.view.getState().pathsOpen).toBe(false);
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await menuAt(0);
      expect(menu().querySelector('.menu-foot')).toBeNull();
    });

    it('shows a refusal of the bar in a box of its own', async () => {
      const { state, keys, linkKeys } = await workspace(pack);
      press(state, (current) => current.presentation.select([keys[0] ?? '', linkKeys[0] ?? '']));
      await frames();
      fireEvent.click(barButton('Find paths between'));
      expect(document.querySelector('.selection-refusal')?.textContent).toBe('Select two entities.');
    });

    it.each([
      ['several rows', [0, 1], /^Copy IDs/, 'a\nb', 'Copied 2 IDs'],
      ['one row', [], /^Copy ID/, 'a', 'Copied 1 ID'],
    ])('copies the IDs of %s and says so once the menu has closed', async (_, chosen, name, text, said) => {
      const texts = written();
      const { state, keys } = await workspace(pack);
      press(state, (current) => current.presentation.select(chosen.map((at) => keys[at] ?? '')));
      await menuAt(0);
      await choose(name);
      expect(screen.queryByRole('menu')).toBeNull();
      expect(texts).toEqual([text]);
      expect(told(state)).toEqual({ status: said, alert: '', drawn: said });
    });

    describe.each([
      ['has no clipboard', undefined],
      ['refuses the write', { writeText: async () => Promise.reject(new Error('denied')) }],
    ])('when the browser %s', (_, clipboard) => {
      const refused = { status: '', alert: 'Could not copy. Nothing was copied.', drawn: 'Could not copy. Nothing was copied.' };
      beforeEach(() => void vi.stubGlobal('navigator', { ...navigator, clipboard }));

      it('says that nothing was copied from a row menu, with one row and no bar', async () => {
        const { state } = await workspace(pack);
        await menuAt(0);
        await choose(/^Copy ID/);
        expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).toBeNull();
        expect(told(state)).toEqual(refused);
      });

      it('says it under the selection’s bar, and keeps the selection', async () => {
        const { state, keys } = await workspace(pack);
        press(state, (current) => current.presentation.select([keys[0] ?? '', keys[1] ?? '']));
        await frames();
        fireEvent.click(barButton('Copy IDs'));
        await frames();
        expect(told(state)).toEqual(refused);
        expect(screen.getByRole('toolbar', { name: 'Selection actions' }).querySelector('.copy-result')).not.toBeNull();
        expect(state.presentation.view.getState().selection.size).toBe(2);
      });

      it('says it after the copy key', async () => {
        const { state, keys } = await workspace(pack);
        press(state, (current) => current.presentation.select([keys[0] ?? '']));
        act(() => row(0).focus());
        fireEvent.keyDown(row(0), { key: 'c', metaKey: true });
        await frames();
        expect(told(state)).toEqual(refused);
        expect(document.activeElement).toBe(row(0));
      });
    });

    it.each([
      ['one row, with no bar to hang under', [], 'copy-result-alone', 'Copied 1 ID'],
      ['several rows, under the bar', [0, 1], 'selection-bar', 'Copied 2 IDs'],
    ])('shows the green box for %s, for 4 seconds', async (_, chosen, holder, text) => {
      written();
      const { state, keys } = await workspace(pack);
      press(state, (current) => current.presentation.select(chosen.map((at) => keys[at] ?? '')));
      await menuAt(0);
      await choose(/^Copy ID/);
      const box = (): HTMLElement | null => document.querySelector('.copy-result');
      expect([box()?.textContent, box()?.dataset.tone, box()?.parentElement?.classList.contains(holder)]).toEqual([text, 'success', true]);
      await act(async () => void (await vi.advanceTimersByTimeAsync(4000)));
      expect(box()).toBeNull();
    });

    it('says in a grey box that there was no ID to copy', async () => {
      written();
      const given = packOf(pack);
      const [a, b] = [packNode('a', given.types[0].type), packNode('b', given.types[1].type)];
      const link = packEdge('rolled', a, b);
      const rolled = { ...link, ref: { sourceId: link.ref.sourceId, aggregate: { type: link.type, from: link.from, to: link.to } } };
      const { state } = await tableWorkspace(given, [a, b], [rolled], {}, 'mac', true);
      open();
      press(state, (current) => current.presentation.select([edgeKey(rolled.ref)]));
      tab(/^Relationships/);
      await frames();
      act(() => row(0).focus());
      fireEvent.keyDown(row(0), { key: 'c', metaKey: true });
      await frames();
      expect([document.querySelector('.copy-result')?.textContent, document.querySelector<HTMLElement>('.copy-result')?.dataset.tone]).toEqual(['No IDs to copy', 'neutral']);
      expect(told(state).alert).toBe('');
    });

    it('keeps a refusal shown through Pin, which leaves the selection as it was', async () => {
      vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
      const { state, keys } = await workspace(pack);
      press(state, (current) => current.presentation.select([keys[0] ?? '', keys[1] ?? '']));
      await frames();
      fireEvent.click(barButton('Copy IDs'));
      await frames();
      fireEvent.click(barButton('Pin'));
      await frames();
      expect(barButton('Unpin')).toBeTruthy();
      expect(told(state).drawn).toBe('Could not copy. Nothing was copied.');
    });

    it('says a copy once: not in the table’s own announcements, nor the canvas’s', async () => {
      written();
      const { state } = await workspace(pack);
      await menuAt(0);
      await choose(/^Copy ID/);
      expect(screen.getAllByRole('status').filter((status) => status.textContent?.includes('Copied'))).toHaveLength(1);
      expect(document.querySelector('.copy-announcement')).toBeNull();
      expect(state.presentation.view.getState().moveNote?.text).toBe('Copied 1 ID');
    });

    it('copies a relationship’s ID from its row', async () => {
      const texts = written();
      const { state } = await workspace(pack);
      tab(/^Relationships/);
      await menuAt(1);
      await choose(/^Copy ID/);
      expect(texts).toEqual(['other']);
    });
  });

  describe('a copy that answers late', () => {
    /** A clipboard whose writes are settled by the test, in the order they were asked. */
    const held = (): { settle: (at: number, ok: boolean) => Promise<void> } => {
      const asked: { resolve: () => void; reject: () => void }[] = [];
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: () => new Promise<void>((resolve, reject) => void asked.push({ resolve, reject: () => reject(new Error('refused')) })) } });
      return {
        settle: async (at, ok) => {
          await act(async () => void (ok ? asked[at]?.resolve() : asked[at]?.reject()));
          await frames();
        },
      };
    };

    it('is not told over the result of a later one from a row menu', async () => {
      const clipboard = held();
      const { state } = await workspace(pack);
      for (const at of [0, 1]) {
        await menuAt(at);
        await choose(/^Copy ID/);
      }
      await clipboard.settle(1, true);
      await clipboard.settle(0, false);
      expect(told(state).drawn).toBe('Copied 1 ID');
    });

    it('is not told over the result of a later one from the copy key', async () => {
      const clipboard = held();
      const { state, keys } = await workspace(pack);
      press(state, (current) => current.presentation.select([keys[0] ?? '']));
      act(() => row(0).focus());
      for (let press_ = 0; press_ < 2; press_ += 1) fireEvent.keyDown(row(0), { key: 'c', metaKey: true });
      await clipboard.settle(1, true);
      await clipboard.settle(0, false);
      expect(told(state).drawn).toBe('Copied 1 ID');
    });

    it('is not told after the source changed and changed back', async () => {
      const clipboard = held();
      const { state, keys } = await workspace(pack);
      press(state, (current) => current.presentation.select([keys[0] ?? '']));
      act(() => row(0).focus());
      fireEvent.keyDown(row(0), { key: 'c', metaKey: true });
      press(state, (current) => current.bindSource('b'));
      press(state, (current) => current.bindSource('a'));
      await clipboard.settle(0, true);
      expect(told(state)).toEqual(SILENT);
    });

    it('is not told once another investigation is shown', async () => {
      const clipboard = held();
      const { state, keys } = await workspace(pack);
      press(state, (current) => current.presentation.select([keys[0] ?? '']));
      act(() => row(0).focus());
      fireEvent.keyDown(row(0), { key: 'c', metaKey: true });
      press(state, (current) => current.bindSource('b'));
      await clipboard.settle(0, true);
      expect(told(state)).toEqual(SILENT);
    });
  });

  describe('the cost of an action’s state', () => {
    it('reads what is drawn once however many items Pin is asked about', async () => {
      const { state, actions, keys } = await workspace(pack);
      const pin = actions.view.getState().find((action) => action.id === 'pin');
      const read = vi.spyOn(state, 'visibleGraph');
      expect(pin?.state?.([...Array.from({ length: 50 }, (_, at) => `["edge",${at}]`), keys[0] ?? ''], state)).toBe('enabled');
      expect(read).toHaveBeenCalledTimes(1);
    });
  });

  describe('a name too long for the menu', () => {
    const cut = (selector: string): void => {
      for (const part of document.querySelectorAll(selector)) {
        Object.defineProperty(part, 'scrollWidth', { configurable: true, value: 300 });
        Object.defineProperty(part, 'clientWidth', { configurable: true, value: 200 });
      }
    };
    const tip = (): string | undefined => document.querySelector('.menu-name-tip')?.textContent ?? undefined;

    it('shows the whole header and the whole item in a tip on hover, and nothing for a name that fits', async () => {
      await workspace(pack);
      tab(/^Relationships/);
      await menuAt(0);
      fireEvent.mouseOver(item(/\(From\)/));
      expect(tip()).toBeUndefined();
      cut('.menu-label-head, .menu-header-title');
      fireEvent.mouseOver(item(/\(From\)/));
      expect(tip()).toBe('Open Title a (From)');
      fireEvent.mouseOver(found('.menu-header-title'));
      expect(tip()).toBe('link-a');
      fireEvent.mouseLeave(found('.context-menu'));
      expect(tip()).toBeUndefined();
    });

    it('shows it after a keyboard open while the first item has the focus, and not after a pointer open', async () => {
      await workspace(pack);
      await menuAt(0);
      cut('.menu-label, .menu-header-title');
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'ArrowDown' });
      expect(tip()).toBeUndefined();
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      fireEvent.keyDown(row(0), { key: 'F10', shiftKey: true });
      await frames();
      cut('.menu-label, .menu-header-title');
      act(() => void (document.activeElement instanceof HTMLElement && document.activeElement.blur()));
      act(() => found('[role="menuitem"]', menu()).focus());
      expect(tip()).toBe('Show relationships');
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'ArrowDown' });
      expect(tip()).toBeUndefined();
    });
  });
});
