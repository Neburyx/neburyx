import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CreateExportResponse, ExportRequest } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient, ApiResult, DownloadedFile } from '../api/client.js';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { BannerProvider } from '../banner/banner-context.js';
import { createBannerController } from '../banner/banner-controller.js';
import { shownState } from '../lifecycle/harness.js';
import type { ClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { shownColumns } from './columns.js';
import { entityRows } from './row-model.js';
import { PACKS, packEdge, packNode, packOf } from './table-kit.js';
import type { ListedTable } from './table-csv.js';
import { TableCsvAnnouncer, TableCsvSection } from './table-csv-section.js';

const [PACK_NAME] = PACKS;
const pack = packOf(PACK_NAME);
const [first] = pack.types;
const a = packNode('A-1', first.type);
const b = packNode('A-2', first.type);
const edges = [packEdge('L-1', a, b, '2026-10-05T09:30:00Z')];
const LISTED: ListedTable = { tab: 'entities', columns: shownColumns('entities', { entities: {}, relationships: {} }), entityRows: entityRows([a, b], edges, pack.profile), relationshipRows: [], shownRows: 2, loaded: { nodes: [a, b], edges }, profile: pack.profile, sourceName: 'Source A' };
const NO_ROWS: ListedTable = { ...LISTED, entityRows: [], shownRows: 0 };

const RECORD: CreateExportResponse = { id: '11111111-1111-4111-8111-111111111111', status: 'ready', format: 'csv', filename: 'neburyx-table-20261127T101500Z.csv', sizeBytes: 10, createdAt: '2026-11-27T10:15:00Z', expiresAt: '2026-12-04T10:15:00Z' };
const ok = <T,>(value: T): Promise<ApiResult<T>> => Promise.resolve({ ok: true, value });

function draw(state: ClientState, client: ApiClient, listed: ListedTable | undefined = LISTED) {
  const banner = createBannerController();
  const tree = (shown: boolean) => (
    <ClientStateProvider state={state}>
      <ApiClientProvider client={client}>
        <BannerProvider controller={banner}>
          {shown ? <TableCsvSection listed={listed} /> : null}
          <TableCsvAnnouncer />
        </BannerProvider>
      </ApiClientProvider>
    </ClientStateProvider>
  );
  const view = render(tree(true));
  return { banner, close: () => view.rerender(tree(false)), reopen: () => view.rerender(tree(true)) };
}

const said = (): string => screen.getByRole('status').textContent ?? '';
const messages = (): string[] => [...document.querySelectorAll('.table-csv-message')].map((element) => element.textContent ?? '');
const settle = async (): Promise<void> => act(async () => undefined);

let state: ClientState;
beforeEach(() => {
  state = shownState('open');
  act(() => {
    state.presentation.setTableOpen(true);
    state.presentation.setTableColumnsOpen(true);
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Copy table as CSV in the menu', () => {
  it('puts the listed table on the clipboard, says what was copied, and goes back after 4 s, the focus staying on the action throughout', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn((_text: string) => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    draw(state, fakeClient());
    const action = screen.getByRole('button', { name: 'Copy table as CSV' });
    action.focus();
    fireEvent.click(action);
    await settle();
    expect(document.activeElement).toBe(action);
    expect(writeText.mock.calls[0]?.[0]).toMatch(/^"Entity","Type","Key property","Last observed \(UTC\)"\r\n"Title A-1"/);
    expect(document.querySelector('.table-csv-action[data-done]')?.textContent).toBe('Copied 2 rows · 4 columns');
    expect(said()).toBe('Copied 2 rows · 4 columns');
    fireEvent.click(action);
    expect(writeText.mock.calls).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(screen.getByRole('button', { name: 'Copy table as CSV' })).toBe(action);
    expect(document.activeElement).toBe(action);
  });

  it('says the copy was refused when the browser refuses, until the menu closes', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(new Error('denied')) } });
    const drawn = draw(state, fakeClient());
    fireEvent.click(screen.getByRole('button', { name: 'Copy table as CSV' }));
    await settle();
    expect(messages()).toEqual(['Could not copy. Nothing was copied.']);
    drawn.close();
    drawn.reopen();
    expect(messages()).toEqual([]);
  });
});

describe('Export table (CSV) in the menu', () => {
  it('sends the listed table with the session mask, then offers the file, kept when the menu closes and opens again', async () => {
    const sent: ExportRequest[] = [];
    const client = fakeClient({ createExport: (_id, request) => (sent.push(request), ok(RECORD)) });
    act(() => state.setMask(true));
    const drawn = draw(state, client);
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    expect(sent).toEqual([expect.objectContaining({ kind: 'table-csv', tab: 'entities', rows: [a.ref, b.ref], mask: true })]);
    expect(messages()).toEqual(['Export ready · 2 of 2 loaded rowsDownload CSV']);
    expect(said()).toBe('Export ready · 2 of 2 loaded rows');
    drawn.close();
    drawn.reopen();
    expect(messages()).toEqual(['Export ready · 2 of 2 loaded rowsDownload CSV']);
  });

  it('announces a file that becomes ready while the menu is closed', async () => {
    let answer: (value: ApiResult<CreateExportResponse>) => void = () => undefined;
    const client = fakeClient({ createExport: () => new Promise((resolve) => (answer = resolve)) });
    const drawn = draw(state, client);
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    drawn.close();
    act(() => state.presentation.setTableColumnsOpen(false));
    await act(async () => answer({ ok: true, value: RECORD }));
    expect(said()).toBe('Table export ready. Open the Columns menu to download.');
  });

  it('drops the ready file when the mask is switched on', async () => {
    draw(state, fakeClient({ createExport: () => ok(RECORD) }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    act(() => state.setMask(true));
    expect(messages()).toEqual([]);
  });

  it('says the file expired once its time is past, with no link', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-04T10:14:59Z') });
    draw(state, fakeClient({ createExport: () => ok(RECORD) }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(messages()).toEqual(['This export has expired. Export again to make a new file.']);
  });

  it('says the record could not be kept, and Try again sends the same table again with the same key and gives the focus to Export', async () => {
    const keys: string[] = [];
    let calls = 0;
    const client = fakeClient({
      createExport: (_id, _request, key) => {
        keys.push(key);
        calls += 1;
        return calls === 1 ? Promise.resolve({ ok: false, failure: { code: 'AUDIT_UNAVAILABLE', message: 'm', retryable: true, traceId: 'tr-1' } }) : ok(RECORD);
      },
    });
    draw(state, client);
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    expect(messages()).toEqual(['The record of this export could not be kept, so no file was made.Trace tr-1Try again']);
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus();
    fireEvent.click(retry);
    await settle();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(document.activeElement?.textContent).toBe('Export table (CSV)');
  });

  it('shows the refused-download banner and drops the file when access changed', async () => {
    const download = (): Promise<ApiResult<DownloadedFile>> => Promise.resolve({ ok: false, failure: { code: 'ACCESS_DENIED', message: 'm', retryable: false, traceId: 'tr-2', details: { reason: 'access-changed' } } });
    const drawn = draw(state, fakeClient({ createExport: () => ok(RECORD), downloadExport: download }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await settle();
    expect(drawn.banner.view.getState().banner?.headline).toBe('Your access changed since this export was made.');
    expect(messages()).toEqual([]);
  });

  it('says the file expired when the server no longer has it', async () => {
    const download = (): Promise<ApiResult<DownloadedFile>> => Promise.resolve({ ok: false, failure: { code: 'NOT_FOUND', message: 'm', retryable: false, traceId: 'tr-3' } });
    draw(state, fakeClient({ createExport: () => ok(RECORD), downloadExport: download }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await settle();
    expect(messages()).toEqual(['This export has expired. Export again to make a new file.']);
  });

  it('offers neither action with no listed row, sending nothing', () => {
    const createExport = vi.fn();
    draw(state, fakeClient({ createExport }), NO_ROWS);
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    expect(createExport).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Copy table as CSV' }).getAttribute('aria-disabled')).toBe('true');
  });
});
