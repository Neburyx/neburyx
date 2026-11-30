import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExportRequest } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { key } from '../state/test-data.js';
import { PACKS, packEdge, packNode, packOf, textProperty } from './table-kit.js';
import { open, settle, tableWorkspace } from './table-workspace-kit.js';

const region = (): HTMLElement => screen.getByRole('region', { name: 'Table' });
const grid = (): HTMLElement => screen.getByRole('grid');
const type = (text: string): void => void fireEvent.change(within(region()).getByRole('textbox', { name: 'Search rows' }), { target: { value: text } });
const heading = (name: string): HTMLElement => within(grid()).getByRole('columnheader', { name: new RegExp(`^${name}`) });
const tab = (name: RegExp): void => void fireEvent.click(within(region()).getByRole('tab', { name }));
const columnsMenu = (): HTMLElement => {
  if (screen.queryByRole('dialog', { name: 'Columns' }) === null) fireEvent.click(screen.getByRole('button', { name: 'Table columns' }));
  return screen.getByRole('dialog', { name: 'Columns' });
};
/** An action of the menu, which opens it first: call it outside `act`, so the menu is drawn before it is searched. */
const action = (name: string): HTMLElement => within(columnsMenu()).getByRole('button', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) });
const firstCells = (text: string): string[] => text.trimEnd().split('\r\n').slice(1).map((line) => line.split(',')[0] ?? '');

/** The clipboard the copy writes to, put back after each test. */
function clipboard(): ReturnType<typeof vi.fn<(text: string) => Promise<void>>> {
  const writeText = vi.fn((_text: string) => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  return writeText;
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
  vi.restoreAllMocks();
});

describe.each(PACKS)('copy and export of the table as the drawer lists it, over the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const [key1 = ''] = first.keys;
  const ten = packNode('e10', first.type, [textProperty(key1, 'AC-10')]);
  const two = packNode('e2', first.type, [textProperty(key1, 'AC-2')]);
  const three = packNode('e3', second.type);
  const nodes = [ten, two, three];
  const edges = [packEdge('r1', ten, two, '2026-10-01T09:40:00Z'), packEdge('r2', two, three, '2026-10-05T00:00:00Z'), packEdge('r3', ten, three, '2026-10-07T00:00:00Z')];

  /** The graph shown as an investigation of its own, as the export needs one to export from. */
  function asInvestigation(state: ClientState): void {
    const seed = { ...key('a'), mask: state.mask.getState() };
    const record = { title: 'Linked items', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } } as const;
    act(() => void state.show({ id: '0192f000-0000-7000-8000-0000000000b2', sourceId: 'a', record, resultKeys: [seed], nodeRefs: nodes.map((node) => node.ref), edgeRefs: edges.map((edge) => edge.ref) }, [{ key: seed, result: { sourceId: 'a', nodes, edges } }]));
  }

  /** The drawer open on Entities, sorted by Entity descending and searched down to the two rows holding "ac-". */
  async function narrowedAndSorted(answers: Partial<ApiClient> = {}) {
    const made = await tableWorkspace(pack, nodes, edges, answers);
    asInvestigation(made.state);
    open();
    fireEvent.keyDown(heading('Entity'), { key: 'Enter' });
    fireEvent.keyDown(heading('Entity'), { key: 'Enter' });
    type('ac-');
    return made;
  }

  it('copies exactly the rows the search left, in the sorted order, and counts them against the shown rows', async () => {
    const writeText = clipboard();
    await narrowedAndSorted();
    const pressed = action('Copy table as CSV');
    await act(async () => void fireEvent.click(pressed));
    expect(firstCells(writeText.mock.calls[0]?.[0] ?? '')).toEqual(['"Title e10"', '"Title e2"']);
    expect(columnsMenu().textContent).toContain('Copied 2 of 3 rows');
  });

  it('exports the references of exactly those rows, in that order, and no value', async () => {
    const createExport = vi.fn<ApiClient['createExport']>(async () => ({ ok: true, value: { id: 'x-1', expiresAt: new Date(Date.now() + 60_000).toISOString() } }) as Awaited<ReturnType<ApiClient['createExport']>>);
    await narrowedAndSorted({ createExport });
    const pressed = action('Export table (CSV)');
    await act(async () => void fireEvent.click(pressed));
    await settle();
    const request = createExport.mock.calls[0]?.[1] as Extract<ExportRequest, { kind: 'table-csv' }> | undefined;
    expect(request?.tab).toBe('entities');
    expect(request?.rows).toEqual([ten.ref, two.ref]);
    expect(JSON.stringify(request)).not.toContain('AC-');
  });

  it('carries, while grouped, the rows of expanded groups only, and leaves out the rows of a folded group', async () => {
    const writeText = clipboard();
    const { state } = await tableWorkspace(pack, nodes, edges);
    open();
    act(() => state.presentation.setTableGrouping('entities', { by: 'type', name: 'Type' }));
    const firstGroup = [...within(screen.getByRole('treegrid')).getAllByRole('row')].find((row) => row.dataset.group !== undefined)?.dataset.group ?? '';
    act(() => state.presentation.setTableGroupFolded('entities', firstGroup, true));
    const pressed = action('Copy table as CSV');
    await act(async () => void fireEvent.click(pressed));
    expect(firstCells(writeText.mock.calls[0]?.[0] ?? '')).toEqual(['"Title e3"']);
    // a folded group leaves its rows out, so they count as not carried among the shown rows
    expect(columnsMenu().textContent).toMatch(/Copied 1 of 3 rows · \d+ columns/);
  });

  /** Groups the Entities tab by type and folds every group; returns the group keys. */
  function foldAll(state: ClientState): readonly string[] {
    act(() => state.presentation.setTableGrouping('entities', { by: 'type', name: 'Type' }));
    const groups = within(screen.getByRole('treegrid')).getAllByRole('row').flatMap((row) => (row.dataset.group === undefined ? [] : [row.dataset.group]));
    for (const group of groups) act(() => state.presentation.setTableGroupFolded('entities', group, true));
    return groups;
  }

  it('says every group is collapsed, under Export, with both actions unusable and in the Tab order, and expanding a group ends it', async () => {
    const { state } = await tableWorkspace(pack, nodes, edges);
    asInvestigation(state);
    open();
    const [first = ''] = foldAll(state);
    for (const name of ['Copy table as CSV', 'Export table (CSV)']) {
      expect(action(name).getAttribute('aria-disabled')).toBe('true');
      expect(action(name).hasAttribute('disabled')).toBe(false);
    }
    expect(columnsMenu().querySelector('.table-csv-note')?.textContent).toBe('Every group is collapsed.Expand a group to copy or export its rows.');
    expect(columnsMenu().textContent).not.toContain('No rows are listed.');
    act(() => state.presentation.setTableGroupFolded('entities', first, false));
    expect(columnsMenu().querySelector('.table-csv-note')).toBeNull();
    expect(action('Export table (CSV)').getAttribute('aria-disabled')).toBeNull();
  });

  it('keeps "No rows are listed." when grouped rows are all left out by the search, not by the groups', async () => {
    const { state } = await tableWorkspace(pack, nodes, edges);
    asInvestigation(state);
    open();
    act(() => state.presentation.setTableGrouping('entities', { by: 'type', name: 'Type' }));
    type('no row holds this');
    expect(columnsMenu().querySelector('.table-csv-note')?.textContent).toBe('No rows are listed.');
  });

  it('exports, while grouped, the references of the rows of expanded groups only, leaving out the rows of a folded group', async () => {
    const createExport = vi.fn<ApiClient['createExport']>(async () => ({ ok: true, value: { id: 'x-1', expiresAt: new Date(Date.now() + 60_000).toISOString() } }) as Awaited<ReturnType<ApiClient['createExport']>>);
    const { state } = await tableWorkspace(pack, nodes, edges, { createExport });
    asInvestigation(state);
    open();
    act(() => state.presentation.setTableGrouping('entities', { by: 'type', name: 'Type' }));
    const firstGroup = [...within(screen.getByRole('treegrid')).getAllByRole('row')].find((row) => row.dataset.group !== undefined)?.dataset.group ?? '';
    act(() => state.presentation.setTableGroupFolded('entities', firstGroup, true));
    const pressed = action('Export table (CSV)');
    await act(async () => void fireEvent.click(pressed));
    await settle();
    const request = createExport.mock.calls[0]?.[1] as Extract<ExportRequest, { kind: 'table-csv' }> | undefined;
    expect(request?.rows).toEqual([three.ref]);
    expect(columnsMenu().textContent).toContain('Export ready · 1 of 3 loaded rows');
  });

  it('carries on Relationships only the rows its search leaves, in the order drawn', async () => {
    const writeText = clipboard();
    await tableWorkspace(pack, nodes, edges);
    open();
    tab(/^Relationships/);
    type('e10');
    const drawn = within(grid()).queryAllByRole('row').length - 1;
    const pressed = action('Copy table as CSV');
    await act(async () => void fireEvent.click(pressed));
    const lines = (writeText.mock.calls[0]?.[0] ?? '').trimEnd().split('\r\n').slice(1);
    expect(lines).toHaveLength(drawn);
    expect(lines.length).toBeLessThan(edges.length);
    expect(columnsMenu().textContent).toContain(`Copied ${lines.length} of 3 rows`);
  });
});
