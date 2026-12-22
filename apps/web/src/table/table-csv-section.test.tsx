import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CreateExportResponse, ExportRequest, PngExport } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient, ApiResult, DownloadedFile } from '../api/client.js';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { BannerProvider } from '../banner/banner-context.js';
import { createBannerController } from '../banner/banner-controller.js';
import { shownState } from '../lifecycle/harness.js';
import { createShellData, ShellDataProvider } from '../shell/shell-data.js';
import { me } from '../test-utils.js';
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
  vi.setSystemTime(Date.parse('2026-11-27T10:15:00Z'));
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
  it('says nothing of a copy that answers after another workspace took its place', async () => {
    let answer: () => void = () => undefined;
    vi.stubGlobal('navigator', { clipboard: { writeText: () => new Promise<void>((done) => (answer = done)) } });
    draw(state, fakeClient({}));
    fireEvent.click(screen.getByRole('button', { name: /Copy table as CSV/ }));
    act(() => state.bindSource('source-b'));
    answer();
    await settle();
    expect(said()).toBe('');
    expect(messages()).toEqual([]);
  });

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

describe('the table export kept true to the investigation', () => {
  const pending = () => {
    let answer: (value: ApiResult<CreateExportResponse>) => void = () => undefined;
    const createExport = vi.fn(() => new Promise<ApiResult<CreateExportResponse>>((resolve) => (answer = resolve)));
    return { createExport, answer: (value: ApiResult<CreateExportResponse>) => answer(value) };
  };

  it('sets aside the answer to an export sent without the mask when the mask is switched on before it comes', async () => {
    const asked = pending();
    draw(state, fakeClient({ createExport: asked.createExport }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    act(() => state.setMask(true));
    await act(async () => asked.answer({ ok: true, value: RECORD }));
    expect(messages()).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Download CSV' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Export table (CSV)' }).getAttribute('aria-disabled')).toBeNull();
  });

  it('keeps an export sent masked when the mask is switched on again', async () => {
    act(() => state.setMask(true));
    const asked = pending();
    draw(state, fakeClient({ createExport: asked.createExport }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    act(() => state.setMask(true));
    await act(async () => asked.answer({ ok: true, value: RECORD }));
    expect(messages()).toEqual(['Export ready · 2 of 2 loaded rowsDownload CSV']);
  });

  it('drops the ready file when the source changes', async () => {
    draw(state, fakeClient({ createExport: () => ok(RECORD) }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    const record = state.investigation.getState().record;
    if (record === null) throw new Error('no record');
    act(() => state.describeInvestigation({ ...record, sourceState: 'repointed' }));
    expect(messages()).toEqual([]);
  });

  it('drops the ready file when the investigation is left', async () => {
    draw(state, fakeClient({ createExport: () => ok(RECORD) }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    const id = state.investigation.getState().id;
    if (id === null) throw new Error('no investigation');
    act(() => state.forget(id));
    expect(messages()).toEqual([]);
  });

  it('keeps a file that expires a month from now ready until then', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-11-01T10:15:00Z') });
    draw(state, fakeClient({ createExport: () => ok({ ...RECORD, expiresAt: '2026-12-01T10:15:00Z' }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    await act(async () => vi.advanceTimersByTimeAsync(29 * 24 * 60 * 60 * 1000));
    expect(messages()).toEqual(['Export ready · 2 of 2 loaded rowsDownload CSV']);
    await act(async () => vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000));
    expect(messages()).toEqual(['This export has expired. Export again to make a new file.']);
  });

  it('says the export failed, and offers Try again, when the answer holds no file', async () => {
    const picture: PngExport = { format: 'png', filename: 'x.png', header: { source: 's', exported: '2026-11-27T10:15:00Z', scope: 'current view (partial)', coverage: { shown: 1, notRetrieved: { value: 0, quality: 'exact', scope: 's' }, uncounted: 0 }, masking: 'off', lines: [] } };
    draw(state, fakeClient({ createExport: () => ok(picture) }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    expect(messages()).toEqual(['Export failed. No file was made.Try again']);
  });

  it('Export again opens the menu on the tab last exported and sends what is listed now with a new key', async () => {
    const keys: string[] = [];
    const download = (): Promise<ApiResult<DownloadedFile>> => Promise.resolve({ ok: false, failure: { code: 'ACCESS_DENIED', message: 'm', retryable: false, traceId: 'tr-2', details: { reason: 'access-changed' } } });
    const drawn = draw(state, fakeClient({ createExport: (_id, _request, key) => (keys.push(key), ok(RECORD)), downloadExport: download }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await settle();
    act(() => state.presentation.setTableColumnsOpen(false));
    act(() => drawn.banner.view.getState().banner?.actions.find((action) => action.label === 'Export again')?.run());
    await settle();
    expect(state.presentation.view.getState().tableColumnsOpen).toBe(true);
    expect(state.presentation.view.getState().tableTab).toBe('entities');
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('Export again only opens the menu when Export cannot be used now', async () => {
    const createExport = vi.fn(() => ok(RECORD));
    const download = (): Promise<ApiResult<DownloadedFile>> => Promise.resolve({ ok: false, failure: { code: 'ACCESS_DENIED', message: 'm', retryable: false, traceId: 'tr-2', details: { reason: 'access-changed' } } });
    const banner = createBannerController();
    const tree = (listed: ListedTable) => (
      <ClientStateProvider state={state}>
        <ApiClientProvider client={fakeClient({ createExport, downloadExport: download })}>
          <BannerProvider controller={banner}>
            <TableCsvSection listed={listed} />
            <TableCsvAnnouncer />
          </BannerProvider>
        </ApiClientProvider>
      </ClientStateProvider>
    );
    const view = render(tree(LISTED));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await settle();
    view.rerender(tree(NO_ROWS));
    act(() => banner.view.getState().banner?.actions.find((action) => action.label === 'Export again')?.run());
    await settle();
    expect(state.presentation.view.getState().tableColumnsOpen).toBe(true);
    expect(createExport).toHaveBeenCalledTimes(1);
  });

  it('shows the source-changed banner and drops the file when the source of the export changed', async () => {
    const download = (): Promise<ApiResult<DownloadedFile>> => Promise.resolve({ ok: false, failure: { code: 'ACCESS_DENIED', message: 'm', retryable: false, traceId: 'tr-4', details: { reason: 'export-source-changed' } } });
    const drawn = draw(state, fakeClient({ createExport: () => ok(RECORD), downloadExport: download }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await settle();
    expect(drawn.banner.view.getState().banner?.headline).toBeTruthy();
    expect(drawn.banner.view.getState().banner?.actions).toEqual([]);
    expect(messages()).toEqual([]);
  });
});

describe('the table copy and export said aloud', () => {
  it('says the same confirmation again when the same table is copied again', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.resolve() } });
    draw(state, fakeClient());
    const words = () => screen.getByRole('status').firstElementChild;
    fireEvent.click(screen.getByRole('button', { name: 'Copy table as CSV' }));
    await settle();
    const first = words();
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    fireEvent.click(screen.getByRole('button', { name: 'Copy table as CSV' }));
    await settle();
    expect(words()?.textContent).toBe(first?.textContent);
    expect(words()).not.toBe(first);
  });
});

describe('a download that fails while the file is kept', () => {
  const failing = (code: 'NETWORK_UNAVAILABLE' | 'RATE_LIMITED' | 'INTERNAL_ERROR') => {
    let fail = true;
    const saved: DownloadedFile[] = [];
    const file: DownloadedFile = { blob: new Blob(['x']), filename: 'neburyx-table-20261127T101500Z.csv' };
    const downloadExport = (): Promise<ApiResult<DownloadedFile>> => Promise.resolve(fail ? { ok: false, failure: code === 'NETWORK_UNAVAILABLE' ? { code } : { code, message: 'm', retryable: true, traceId: 'tr-5', ...(code === 'RATE_LIMITED' ? { details: { retryAfterMs: 5000 } } : {}) } } : { ok: true, value: file });
    return { downloadExport, saved, succeed: () => (fail = false) };
  };

  it.each(['NETWORK_UNAVAILABLE', 'RATE_LIMITED', 'INTERNAL_ERROR'] as const)('keeps the ready box and Download CSV after %s, says so once, with no trace and no countdown', async (code) => {
    const answers = failing(code);
    draw(state, fakeClient({ createExport: () => ok(RECORD), downloadExport: answers.downloadExport }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    const link = screen.getByRole('button', { name: 'Download CSV' });
    link.focus();
    fireEvent.click(link);
    await settle();
    expect(messages()).toEqual(['Export ready · 2 of 2 loaded rowsCould not download.The file is still ready.Download CSV']);
    expect(said()).toBe('Could not download. The file is still ready.');
    expect(document.activeElement).toBe(link);
    expect(document.querySelector('.table-csv-trace')).toBeNull();
  });

  it('ends the line when a download starts, and says it again when that one fails too', async () => {
    const answers = failing('INTERNAL_ERROR');
    let resolveSecond: () => void = () => undefined;
    let calls = 0;
    const downloadExport = (): Promise<ApiResult<DownloadedFile>> => {
      calls += 1;
      return calls === 1 ? answers.downloadExport() : new Promise((resolve) => (resolveSecond = () => resolve({ ok: false, failure: { code: 'INTERNAL_ERROR', message: 'm', retryable: true, traceId: 'tr-6' } })));
    };
    draw(state, fakeClient({ createExport: () => ok(RECORD), downloadExport }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await settle();
    const first = screen.getByRole('status').firstElementChild;
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(document.querySelector('.table-csv-download-failed')).toBeNull();
    await act(async () => resolveSecond());
    expect(document.querySelector('.table-csv-download-failed')?.textContent).toBe('Could not download.The file is still ready.');
    expect(screen.getByRole('status').firstElementChild).not.toBe(first);
  });

  it('ends the line when the menu closes, keeping the file', async () => {
    const answers = failing('INTERNAL_ERROR');
    const drawn = draw(state, fakeClient({ createExport: () => ok(RECORD), downloadExport: answers.downloadExport }));
    fireEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await settle();
    drawn.close();
    drawn.reopen();
    expect(messages()).toEqual(['Export ready · 2 of 2 loaded rowsDownload CSV']);
  });
});

describe('Export table (CSV) for a person who can save nothing', () => {
  it.each([
    ['is off with its reason', ['explore'] as const, 'A Viewer cannot export.'],
    ['is offered to a person who may export', ['explore', 'save', 'export'] as const, undefined],
  ])('%s', async (_name, capabilities, reason) => {
    const shell = createShellData(fakeClient({ getMe: () => ok(me({ capabilities: [...capabilities] })) }));
    render(
      <ShellDataProvider store={shell}>
        <ClientStateProvider state={state}>
          <ApiClientProvider client={fakeClient()}>
            <BannerProvider controller={createBannerController()}>
              <TableCsvSection listed={LISTED} />
            </BannerProvider>
          </ApiClientProvider>
        </ClientStateProvider>
      </ShellDataProvider>,
    );
    await settle();
    const action = screen.getByRole('button', { name: 'Export table (CSV)' });
    expect(action.getAttribute('aria-disabled') === 'true' || action.hasAttribute('disabled')).toBe(reason !== undefined);
    expect(screen.queryByText('A Viewer cannot export.')?.textContent).toBe(reason);
  });
});
