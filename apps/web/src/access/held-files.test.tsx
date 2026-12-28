import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import type { CreateExportResponse, EvidencePackList, EvidencePackListItem, InvestigationListResponse } from '@neburyx/contracts';
import type { ApiClient, ApiResult, DownloadedFile } from '../api/client.js';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { BannerProvider } from '../banner/banner-context.js';
import { createBannerController } from '../banner/banner-controller.js';
import { clearedFileLine, PACK_DOWNLOAD_BUSY } from '../exports/copy.js';
import { renderExport, shownState } from '../exports/harness.js';
import { NO_VIEWS, showing } from '../investigations-page/copy.js';
import { InvestigationsPage } from '../investigations-page/investigations-page.js';
import { pagedClient, rowsOf, viewsOf } from '../investigations-page/page-fixtures.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { renderApp, source } from '../test-utils.js';
import { matchingText } from '../assistant/new-chat/copy.js';
import { NewChatPicker } from '../assistant/new-chat/new-chat-picker.js';
import { shownColumns } from '../table/columns.js';
import { entityRows } from '../table/row-model.js';
import { packEdge, packNode, packOf, PACKS } from '../table/table-kit.js';
import type { ListedTable } from '../table/table-csv.js';
import { TableCsvAnnouncer, TableCsvSection } from '../table/table-csv-section.js';
import { CLEARED_LINE, HELD_RETRY, UNCHECKED_LINE } from './copy.js';
import { ACCESS, heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS, under } from './held-kit.js';
import { refReads } from './held-restricted-kit.js';
import { EVIDENCE_FOOTNOTE } from '../investigations-page/copy.js';
import { MORE_THAN_SHOWN } from '../home/copy.js';

vi.mock('../exports/picture.js', async (original) => ({ ...(await original<typeof import('../exports/picture.js')>()), composePicture: async () => new Blob(['final'], { type: 'image/png' }) }));

const UNREACHABLE = 'The source did not answer. Try again shortly.';
const SOURCE_LINE = 'The source of this export changed since it was made. The file is no longer available.';
const NOT_SAVED_LINE = 'This file could not be checked, so it is not saved.';
const settle = async (): Promise<void> => act(async () => undefined);
const ok = <T,>(value: T): Promise<ApiResult<T>> => Promise.resolve({ ok: true, value });
const file: DownloadedFile = { blob: new Blob(['{}']), filename: 'view.json' };
const RECORD: CreateExportResponse = { id: '11111111-1111-4111-8111-111111111111', status: 'ready', format: 'json', filename: 'view.json', sizeBytes: 2, createdAt: '2026-11-27T10:15:00.000Z', expiresAt: '2030-11-27T10:15:00.000Z' };

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const clicks = vi.fn();
function savingSpy() {
  clicks.mockReset();
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => undefined;
  return vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(clicks);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a file the export dialog holds or waits for, when access changes', () => {
  async function dialog({ untagged = false } = {}) {
    savingSpy();
    const state = shownState('open');
    const record = heldRecord(state, { sourceId: 'demo' });
    await settle();
    if (untagged) await record.change(undefined);
    const answer = deferred<ApiResult<DownloadedFile>>();
    const downloads = vi.fn(() => answer.promise);
    renderExport(state, { createExport: () => ok(untagged ? RECORD : under(RECORD, TAGS)), downloadExport: downloads, evidencePackStatus: () => ok({ available: false, reason: 'not-configured' }) }, undefined, record.shell);
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Download/ }));
    await settle();
    expect(downloads).toHaveBeenCalledTimes(1);
    const arrive = async (): Promise<void> => {
      await act(async () => answer.resolve({ ok: true, value: file }));
    };
    return { record, arrive, downloads };
  }

  it.each([
    ['names another allowance than it was asked under', under(RECORD, OTHER_ALLOWANCE), clearedFileLine('changed', 'file')],
    ['names no access', RECORD, NOT_SAVED_LINE],
  ])('takes what a file was made under from the reply that made it: nothing is downloaded where it %s', async (_name, reply, line) => {
    savingSpy();
    const state = shownState('open');
    const record = heldRecord(state, { sourceId: 'demo' });
    await settle();
    const downloads = vi.fn(() => ok(file));
    renderExport(state, { createExport: () => ok(reply), downloadExport: downloads, evidencePackStatus: () => ok({ available: false, reason: 'not-configured' }) }, undefined, record.shell);
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Download/ }));
    await settle();
    expect(clicks).not.toHaveBeenCalled();
    expect(within(screen.getByRole('dialog')).getByText(line)).toBeTruthy();
  });

  it('saves what arrives under the same tags', async () => {
    const h = await dialog();
    await h.arrive();
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['another allowance', OTHER_ALLOWANCE, clearedFileLine('changed', 'file')],
    ['another source', OTHER_IDENTITY, SOURCE_LINE],
  ])('discards a download that arrives under %s, says so and sends nothing again', async (_name, tags, line) => {
    const h = await dialog();
    await h.record.change(tags);
    await h.arrive();
    expect(clicks).not.toHaveBeenCalled();
    expect(within(screen.getByRole('dialog')).getByText(line)).toBeTruthy();
    expect(h.downloads).toHaveBeenCalledTimes(1);
  });

  it('keeps what arrives while the source has no tag, offers it once one is given, and saves only on the press', async () => {
    const h = await dialog();
    await h.record.change(undefined);
    await h.arrive();
    expect(clicks).not.toHaveBeenCalled();
    expect(within(screen.getByRole('dialog')).getByText(UNREACHABLE)).toBeTruthy();
    await h.record.change(TAGS);
    expect(clicks).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: /^Download/ })[0] as HTMLElement);
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it('says not checked, and not that the source changed, of a file asked for while the source had no tag', async () => {
    const h = await dialog({ untagged: true });
    await h.arrive();
    await h.record.change(TAGS);
    expect(clicks).not.toHaveBeenCalled();
    expect(within(screen.getByRole('dialog')).getByText(NOT_SAVED_LINE)).toBeTruthy();
    expect(within(screen.getByRole('dialog')).queryByText(SOURCE_LINE)).toBeNull();
  });

  it('does not save a kept file under a button that names another setting', async () => {
    const h = await dialog();
    await h.record.change(undefined);
    await h.arrive();
    await h.record.change(TAGS);
    const box = within(screen.getByRole('dialog'));
    await userEvent.click(box.getByRole('button', { name: 'Mask critical fields' }));
    await userEvent.click(box.getAllByRole('button', { name: /^Download/ })[0] as HTMLElement);
    await settle();
    // the file under the new setting is asked for: nothing kept is saved
    expect(h.downloads).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a setting is changed', () => userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mask critical fields' }))],
    ['the dialog is left', async () => cleanup()],
  ])('saves no kept file where %s while the record is read', async (_name, leave) => {
    const h = await dialog();
    await h.record.change(undefined);
    await h.arrive();
    await h.record.change(TAGS);
    const release = h.record.hold();
    await userEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: /^Download/ })[0] as HTMLElement);
    await act(async () => void (await leave()));
    await act(async () => release());
    await settle();
    expect(clicks).not.toHaveBeenCalled();
  });

  it('offers no other download while a kept file is judged', async () => {
    const h = await dialog();
    await h.record.change(undefined);
    await h.arrive();
    await h.record.change(TAGS);
    const release = h.record.hold();
    // the kept file, and asking for the file anew
    const buttons = () => within(screen.getByRole('dialog')).getAllByRole('button', { name: /^(Download|Try again)/ }) as HTMLButtonElement[];
    expect(buttons().map((button) => button.disabled)).toEqual([false, false]);
    await userEvent.click(buttons()[0] as HTMLElement);
    expect(buttons().map((button) => button.disabled)).toEqual([true, true]);
    await act(async () => release());
    await settle();
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(h.downloads).toHaveBeenCalledTimes(1);
  });

  it('offers nothing while the record cannot be read', async () => {
    const h = await dialog();
    h.record.fail();
    await h.record.readAgain();
    await h.arrive();
    expect(clicks).not.toHaveBeenCalled();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: HELD_RETRY })).toBeTruthy();
  });
});

describe('a picture drawn in the browser, for a person for whom a type is restricted', () => {
  const picture = { format: 'png' as const, filename: 'view.png', header: { source: 'demo', exported: '2026-11-10T10:15:00.000Z', scope: 'current view (partial)' as const, coverage: { shown: 1, notRetrieved: { value: 0, quality: 'exact' as const, scope: 'not yet retrieved' }, uncounted: 0 }, masking: 'off' as const, lines: ['source: demo'] } };

  it.each([
    ['is saved when everything in it still reads', false, 1],
    ['is not saved when something in it no longer reads, though the tags are the same', true, 0],
  ])('%s', async (_name, gone, saved) => {
    savingSpy();
    const state = shownState('open');
    const record = heldRecord(state, { sourceId: 'demo', restricted: true });
    await settle();
    const readRefs = vi.fn<ApiClient['readRefs']>(async (request) => ({ ok: true, value: { nodes: [], edges: [], missing: { entities: gone ? request.entities.slice(0, 1) : [], edges: [] }, access: ACCESS } }));
    renderExport(state, { createExport: () => ok(under(picture, TAGS)), readRefs, evidencePackStatus: () => ok({ available: false, reason: 'not-configured' }) }, async () => new Blob(['drawing'], { type: 'image/png' }), record.shell);
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('radio', { name: 'PNG' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Download/ }));
    await settle();
    expect(readRefs).toHaveBeenCalled();
    expect(clicks).toHaveBeenCalledTimes(saved);
  });
});

describe('a ready table file, when access changes', () => {
  const pack = packOf(PACKS[0]);
  const [first] = pack.types;
  const a = packNode('A-1', first.type);
  const b = packNode('A-2', first.type);
  const edges = [packEdge('L-1', a, b, '2026-10-05T09:30:00Z')];
  const listed: ListedTable = { tab: 'entities', columns: shownColumns('entities', { entities: {}, relationships: {} }), entityRows: entityRows([a, b], edges, pack.profile), relationshipRows: [], shownRows: 2, loaded: { nodes: [a, b], edges }, profile: pack.profile, sourceName: 'Source A' };

  async function ready({ untagged = false, download = undefined as (() => Promise<ApiResult<DownloadedFile>>) | undefined } = {}) {
    savingSpy();
    const state = shownState('open');
    act(() => {
      state.presentation.setTableOpen(true);
      state.presentation.setTableColumnsOpen(true);
    });
    const record = heldRecord(state, { sourceId: 'demo' });
    await settle();
    if (untagged) await record.change(undefined);
    const downloads = vi.fn(download ?? (() => ok(file)));
    const view = render(
      <ClientStateProvider state={state}>
        <ApiClientProvider client={fakeClient({ createExport: () => ok(untagged ? RECORD : under(RECORD, TAGS)), downloadExport: downloads })}>
          <BannerProvider controller={createBannerController()}>
            <TableCsvSection listed={listed} />
            <TableCsvAnnouncer />
          </BannerProvider>
        </ApiClientProvider>
      </ClientStateProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    return { record, downloads, view, link: () => screen.queryByRole('button', { name: 'Download CSV' }) };
  }

  it('takes one press at a time, and says the file was not saved when access changes under it', async () => {
    const answer = deferred<ApiResult<DownloadedFile>>();
    const h = await ready({ download: () => answer.promise });
    await userEvent.click(h.link() as HTMLElement);
    await userEvent.click(h.link() as HTMLElement);
    await h.record.change(OTHER_ALLOWANCE);
    await act(async () => answer.resolve({ ok: true, value: file }));
    expect(h.downloads).toHaveBeenCalledTimes(1);
    expect(clicks).not.toHaveBeenCalled();
    expect(screen.getAllByText(clearedFileLine('changed', 'file')).length).toBeGreaterThan(0);
    expect(screen.queryByText(CLEARED_LINE)).toBeNull();
  });

  it('is dropped with its line when the allowance changes', async () => {
    const h = await ready();
    expect(h.link()).not.toBeNull();
    await h.record.change(OTHER_ALLOWANCE);
    expect(h.link()).toBeNull();
    expect(screen.getAllByText(CLEARED_LINE).length).toBeGreaterThan(0);
    expect(h.downloads).not.toHaveBeenCalled();
  });

  it('says not checked of a file asked for while the source had no tag, once it has one', async () => {
    const h = await ready({ untagged: true });
    await h.record.change(TAGS);
    expect(h.link()).toBeNull();
    expect(screen.getAllByText(NOT_SAVED_LINE).length).toBeGreaterThan(0);
    expect(screen.queryByText(SOURCE_LINE)).toBeNull();
    expect(h.downloads).not.toHaveBeenCalled();
  });

  it('saves nothing before the record is read again, when it changed without the page knowing', async () => {
    const h = await ready();
    h.record.changeQuietly(OTHER_ALLOWANCE);
    await userEvent.click(h.link() as HTMLElement);
    await settle();
    expect(clicks).not.toHaveBeenCalled();
  });

  it('keeps the file of a download that arrives while the source has no tag', async () => {
    const answer = deferred<ApiResult<DownloadedFile>>();
    const h = await ready({ download: () => answer.promise });
    await userEvent.click(h.link() as HTMLElement);
    await h.record.change(undefined);
    await act(async () => answer.resolve({ ok: true, value: file }));
    expect(clicks).not.toHaveBeenCalled();
    await h.record.change(TAGS);
    expect(h.link()).not.toBeNull();
    await userEvent.click(h.link() as HTMLElement);
    await settle();
    expect(h.downloads).toHaveBeenCalledTimes(1);
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it('is kept and not offered while the source has no tag, and offered again under the same one', async () => {
    const h = await ready();
    await h.record.change(undefined);
    expect(h.link()).toBeNull();
    expect(screen.getByRole('button', { name: HELD_RETRY })).toBeTruthy();
    await h.record.change(TAGS);
    await userEvent.click(h.link() as HTMLElement);
    await settle();
    expect(clicks).toHaveBeenCalledTimes(1);
  });
});

describe('the evidence packs listed, when access changes', () => {
  const item: EvidencePackListItem = { packId: 'pack-1', investigationId: '0192f000-0000-7000-8000-000000000001', title: 'Case about a source value', ref: null, sourceId: 'a', createdAtUtc: '2026-12-09T14:02:00.000Z', createdBy: 'Local user', sizeBytes: 1000, signature: 'signed' };

  async function page({ untagged = false, download = undefined as (() => Promise<ApiResult<DownloadedFile>>) | undefined } = {}) {
    savingSpy();
    const state = createClientState();
    // a row carries the tags it was read under, and none while the source has none
    const lists = vi.fn(() => ok<EvidencePackList>({ items: [untagged && lists.mock.calls.length === 1 ? item : under(item, TAGS)], nextCursor: null, count: { value: 1, quality: 'exact', scope: 'evidence-packs' } }));
    const client = { ...pagedClient(rowsOf(1), viewsOf(1)).client, evidencePackStatus: () => ok({ available: true as const }), listEvidencePacks: lists, ...(download === undefined ? {} : { downloadEvidencePack: download }) };
    const record = heldRecord(state, { second: 'b' });
    await settle();
    if (untagged) await record.change(undefined);
    render(
      <ClientStateProvider state={state}>
        <ApiClientProvider client={client}>
          {record.within(
            <MemoryRouter initialEntries={['/investigations?tab=evidence']}>
              <InvestigationsPage />
            </MemoryRouter>,
          )}
        </ApiClientProvider>
      </ClientStateProvider>,
    );
    if (untagged) await settle();
    else await screen.findByText(item.title);
    const press = () => userEvent.click(screen.getByRole('button', { name: `Download the evidence pack of ${item.title}` }));
    return { record, lists, press };
  }

  it('stand one line for their source, by its name, where its rows may not be offered', async () => {
    const state = createClientState();
    const items = [item, { ...item, packId: 'pack-2', title: 'Another case about a source value' }].map((row) => under(row, TAGS));
    const lists = () => ok<EvidencePackList>({ items, nextCursor: null, count: { value: 2, quality: 'exact', scope: 'evidence-packs' } });
    const client = { ...pagedClient(rowsOf(1), viewsOf(1)).client, evidencePackStatus: () => ok({ available: true as const }), listEvidencePacks: lists };
    const record = heldRecord(state, { client: { getSources: () => ok({ items: [source('a', { alias: 'First' })], nextCursor: null }) } });
    await settle();
    render(
      <ClientStateProvider state={state}>
        <ApiClientProvider client={client}>
          {record.within(
            <MemoryRouter initialEntries={['/investigations?tab=evidence']}>
              <InvestigationsPage />
            </MemoryRouter>,
          )}
        </ApiClientProvider>
      </ClientStateProvider>,
    );
    await record.readAgain();
    act(() => record.shell.getState().reloadSources());
    await screen.findByText(item.title);
    await record.change(undefined);
    expect(screen.queryByText(item.title)).toBeNull();
    expect(screen.getByText(`First · ${UNREACHABLE}`)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: HELD_RETRY })).toHaveLength(1);
  });

  it('save nothing of a pack before the record is read again, when it changed without the page knowing, and say so', async () => {
    const download = vi.fn(() => ok(file));
    const h = await page({ download });
    h.record.changeQuietly(OTHER_ALLOWANCE);
    await h.press();
    await settle();
    expect(clicks).not.toHaveBeenCalled();
    // nothing was cleared: the pack is still listed, and the line stands under the table it was pressed in
    const line = screen.getByText(clearedFileLine('changed', 'pack'));
    expect(screen.queryByText(CLEARED_LINE)).toBeNull();
    const table = screen.getByRole('table');
    expect(table.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(screen.getByText(EVIDENCE_FOOTNOTE)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keep the line of a refused press while the list is read again', async () => {
    const h = await page({ download: () => ok(file) });
    h.lists.mockImplementation(() => new Promise(() => undefined) as never);
    h.record.changeQuietly(OTHER_ALLOWANCE);
    await h.press();
    await settle();
    expect(screen.queryByText(item.title)).toBeNull();
    expect(screen.getByText(clearedFileLine('changed', 'pack'))).toBeTruthy();
  });

  it('stand under one line for sources whose names are not known', async () => {
    const state = createClientState();
    const items = [under(item, TAGS), under({ ...item, packId: 'pack-2', sourceId: 'b', title: 'Another case about a source value' }, TAGS)];
    const lists = () => ok<EvidencePackList>({ items, nextCursor: null, count: { value: 2, quality: 'exact', scope: 'evidence-packs' } });
    const client = { ...pagedClient(rowsOf(1), viewsOf(1)).client, evidencePackStatus: () => ok({ available: true as const }), listEvidencePacks: lists };
    const record = heldRecord(state, { second: 'b' });
    await settle();
    render(
      <ClientStateProvider state={state}>
        <ApiClientProvider client={client}>
          {record.within(
            <MemoryRouter initialEntries={['/investigations?tab=evidence']}>
              <InvestigationsPage />
            </MemoryRouter>,
          )}
        </ApiClientProvider>
      </ClientStateProvider>,
    );
    await screen.findByText(item.title);
    await record.change(undefined);
    await record.changeSecond(undefined);
    expect(screen.queryByText('Another case about a source value')).toBeNull();
    expect(screen.queryByText(item.title)).toBeNull();
    expect(screen.getAllByRole('button', { name: HELD_RETRY })).toHaveLength(1);
  });

  it('say a pack that could not be checked was not saved, and ask for it anew at the next press', async () => {
    const answer = deferred<ApiResult<DownloadedFile>>();
    const download = vi.fn(() => answer.promise);
    const h = await page({ download });
    await h.press();
    h.record.fail();
    await act(async () => answer.resolve({ ok: true, value: file }));
    await settle();
    expect(clicks).not.toHaveBeenCalled();
    expect(screen.getByText(NOT_SAVED_LINE)).toBeTruthy();
    h.record.restore();
    await h.record.readAgain();
    await h.press();
    await settle();
    expect(download).toHaveBeenCalledTimes(2);
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(NOT_SAVED_LINE)).toBeNull();
  });

  it('stay, and are not read again, when another source changes', async () => {
    const h = await page();
    await h.record.changeSecond(OTHER_ALLOWANCE);
    expect(h.lists).toHaveBeenCalledTimes(1);
    expect(screen.getByText(item.title)).toBeTruthy();
  });

  it('save a download that was out when another source changed', async () => {
    const answer = deferred<ApiResult<DownloadedFile>>();
    const h = await page({ download: () => answer.promise });
    await h.press();
    await h.record.changeSecond(OTHER_ALLOWANCE);
    await act(async () => answer.resolve({ ok: true, value: file }));
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it('are read again when a source that had no tag as they were read is given one', async () => {
    const h = await page({ untagged: true });
    await h.record.change(TAGS);
    expect(h.lists).toHaveBeenCalledTimes(2);
  });

  it('keep nothing of a listed pack that arrives while the source has no tag: the next press asks again', async () => {
    const answer = deferred<ApiResult<DownloadedFile>>();
    const download = vi.fn(() => answer.promise);
    const h = await page({ download });
    await h.press();
    await h.record.change(undefined);
    await act(async () => answer.resolve({ ok: true, value: file }));
    expect(clicks).not.toHaveBeenCalled();
    await h.record.change(TAGS);
    await h.press();
    await settle();
    expect(download).toHaveBeenCalledTimes(2);
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it('are dropped and read again when the allowance changes, and not when it does not', async () => {
    const h = await page();
    await h.record.change(TAGS);
    expect(h.lists).toHaveBeenCalledTimes(1);
    await h.record.change(OTHER_ALLOWANCE);
    expect(h.lists).toHaveBeenCalledTimes(2);
  });

  it('say only that the source is unavailable while it has no tag', async () => {
    const h = await page();
    await h.record.change(undefined);
    expect(screen.queryByText(item.title)).toBeNull();
    expect(screen.queryByRole('button', { name: /Download the evidence pack/ })).toBeNull();
    await h.record.change(TAGS);
    expect(screen.getByText(item.title)).toBeTruthy();
  });

  it('say nothing of a pack while the record cannot be read', async () => {
    const h = await page();
    h.record.fail();
    await h.record.readAgain();
    expect(screen.queryByText(item.title)).toBeNull();
    expect(screen.getByRole('button', { name: HELD_RETRY })).toBeTruthy();
  });
});

describe('the recent entries of Home, when access changes', () => {
  const TITLE = 'Entry titled from a source';
  const read = async (tags = TAGS): Promise<ApiResult<InvestigationListResponse>> => {
    const answered = await pagedClient(rowsOf(1), viewsOf(1)).client.listInvestigations(5);
    return answered.ok ? { ok: true, value: { ...answered.value, items: rowsOf(1).map((item) => under({ ...item, title: TITLE, sourceId: 'a' }, tags)) } } : answered;
  };

  it('are dropped and asked for again on a change, and not offered while the source has no tag', async () => {
    const state = createClientState();
    let tags = TAGS;
    const lists = vi.fn(() => read(tags));
    renderApp('/', fakeClient({ listInvestigations: lists }), state);
    const record = heldRecord(state);
    await screen.findByText(TITLE);
    const before = lists.mock.calls.length;
    tags = OTHER_ALLOWANCE;
    await record.change(OTHER_ALLOWANCE);
    expect(lists.mock.calls.length).toBe(before + 1);
    await record.change(undefined);
    expect(screen.queryByText(TITLE)).toBeNull();
    await record.change(OTHER_ALLOWANCE);
    expect(await screen.findByText(TITLE)).toBeTruthy();
    expect(screen.queryByText(UNCHECKED_LINE)).toBeNull();
  });

  it('say no count of them while entries are left out', async () => {
    const state = createClientState();
    const list = async (): Promise<ApiResult<InvestigationListResponse>> => {
      const answered = await read();
      return answered.ok ? { ok: true, value: { ...answered.value, nextCursor: 'more' } } : answered;
    };
    renderApp('/', fakeClient({ listInvestigations: list }), state);
    const record = heldRecord(state);
    await screen.findByText(TITLE);
    expect(screen.getByText(MORE_THAN_SHOWN)).toBeTruthy();
    await record.change(undefined);
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.queryByText(MORE_THAN_SHOWN)).toBeNull();
  });

  it('are not drawn once their source is no longer listed, where the row names the access it was read under', async () => {
    const state = createClientState();
    renderApp('/', fakeClient({ listInvestigations: () => read() }), state);
    const record = heldRecord(state, { sourceId: 'other' });
    await record.readAgain();
    expect(await screen.findByRole('button', { name: HELD_RETRY })).toBeTruthy();
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('are drawn only under the access they were read under', async () => {
    const state = createClientState();
    renderApp('/', fakeClient({ listInvestigations: () => read() }), state);
    const record = heldRecord(state);
    await screen.findByText(TITLE);
    await record.change(OTHER_ALLOWANCE);
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.getByRole('button', { name: HELD_RETRY })).toBeTruthy();
  });
});

describe('the picker of a new chat, when a source may not be drawn', () => {
  it('says so once for each source, by its name, under the rows that stay, and announces no count then', async () => {
    const state = createClientState();
    const parts = pagedClient(rowsOf(4, (index) => ({ sourceId: index % 2 === 0 ? 'a' : 'b', sourceAlias: index % 2 === 0 ? 'First' : 'Second' })), []);
    const page = parts.client.listInvestigationPage;
    const listInvestigationPage: ApiClient['listInvestigationPage'] = async (query) => {
      const answered = await page(query);
      return answered.ok ? { ok: true, value: { ...answered.value, items: answered.value.items.map((row) => under(row, TAGS)) } } : answered;
    };
    const record = heldRecord(state, { second: 'b' });
    await record.readAgain();
    render(
      <ClientStateProvider state={state}>
        <ApiClientProvider client={{ ...parts.client, listInvestigationPage }}>
          {record.within(
            <MemoryRouter>
              <NewChatPicker anchor={{ current: document.body }} onClose={() => undefined} />
            </MemoryRouter>,
          )}
        </ApiClientProvider>
      </ClientStateProvider>,
    );
    await screen.findByRole('option', { name: /Case 1/ });
    expect(screen.getByText(matchingText(4, false))).toBeTruthy();
    await record.change(undefined);
    expect(screen.queryByRole('option', { name: /Case 1/ })).toBeNull();
    expect(screen.getByRole('option', { name: /Case 2/ })).toBeTruthy();
    expect(screen.getByText(`First · ${UNREACHABLE}`)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: HELD_RETRY })).toHaveLength(1);
    expect(screen.queryByText(matchingText(4, false))).toBeNull();
  });
});

describe('an evidence pack the export dialog made, when access changes', () => {
  async function made(overrides: Partial<ApiClient> = {}, snapshot = () => Promise.resolve(new Blob(['drawing'], { type: 'image/png' })), { restricted = false } = {}) {
    savingSpy();
    const state = shownState('open');
    const record = heldRecord(state, { sourceId: 'demo', restricted });
    await settle();
    const create = vi.fn(() => ok(under({ packId: 'pack-1', sha256: 'a'.repeat(64), sizeBytes: 1200, createdAtUtc: '2026-12-11T10:15:00.000Z' }, TAGS)));
    renderExport(state, { evidencePackStatus: () => ok({ available: true as const }), createEvidencePack: create, ...overrides }, snapshot, record.shell);
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    const box = () => within(screen.getByRole('dialog'));
    await userEvent.click(box().getByRole('radio', { name: 'Evidence pack' }));
    await userEvent.click(box().getByRole('button', { name: 'Create evidence pack' }));
    await settle();
    return { record, box, create };
  }

  it('says nothing of it, and offers no way to it, while the access cannot be checked', async () => {
    const h = await made();
    expect(h.box().getByText('Evidence pack created.')).toBeTruthy();
    await h.record.change(undefined);
    expect(h.box().queryByText('Evidence pack created.')).toBeNull();
    expect(h.box().queryByRole('link', { name: 'Open in Evidence packs' })).toBeNull();
  });

  it('keeps the file of a download that arrives while the source has no tag', async () => {
    const answer = deferred<ApiResult<DownloadedFile>>();
    const download = vi.fn(() => answer.promise);
    const h = await made({ downloadEvidencePack: download });
    await userEvent.click(h.box().getByRole('button', { name: 'Download pack' }));
    await h.record.change(undefined);
    await act(async () => answer.resolve({ ok: true, value: file }));
    expect(clicks).not.toHaveBeenCalled();
    await h.record.change(TAGS);
    await userEvent.click(h.box().getByRole('button', { name: 'Download pack' }));
    expect(download).toHaveBeenCalledTimes(1);
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it('says a press that could not be judged saved nothing, also once the record is back, until a press saves it', async () => {
    const answer = deferred<ApiResult<DownloadedFile>>();
    const h = await made({ downloadEvidencePack: () => answer.promise });
    await userEvent.click(h.box().getByRole('button', { name: 'Download pack' }));
    h.record.fail();
    await act(async () => answer.resolve({ ok: true, value: file }));
    await settle();
    h.record.restore();
    await h.record.change(TAGS);
    expect(clicks).not.toHaveBeenCalled();
    expect(h.box().getByText(clearedFileLine('unresolved'))).toBeTruthy();
    await userEvent.click(h.box().getByRole('button', { name: 'Download pack' }));
    await settle();
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(h.box().queryByText(clearedFileLine('unresolved'))).toBeNull();
  });

  it.each([
    ['the page is told while the download is out', false],
    ['the page learns of it as the file arrives', true],
  ])('says the pack was not saved where access changes and %s', async (_name, quietly) => {
    const answer = deferred<ApiResult<DownloadedFile>>();
    const h = await made({ downloadEvidencePack: () => answer.promise });
    await userEvent.click(h.box().getByRole('button', { name: 'Download pack' }));
    if (quietly) h.record.changeQuietly(OTHER_ALLOWANCE);
    else await h.record.change(OTHER_ALLOWANCE);
    await act(async () => answer.resolve({ ok: true, value: file }));
    await settle();
    expect(clicks).not.toHaveBeenCalled();
    expect(h.box().getByText(clearedFileLine('changed', 'pack'))).toBeTruthy();
    expect(h.box().queryByText(CLEARED_LINE)).toBeNull();
  });

  it('saves nothing kept of one pack at the press for the next one', async () => {
    const answer = deferred<ApiResult<DownloadedFile>>();
    const download = vi.fn(() => ok(file)).mockImplementationOnce(() => answer.promise);
    const h = await made({ downloadEvidencePack: download });
    await userEvent.click(h.box().getByRole('button', { name: 'Download pack' }));
    h.record.fail();
    await act(async () => answer.resolve({ ok: true, value: file }));
    await settle();
    h.record.restore();
    await h.record.change(TAGS);
    await userEvent.click(h.box().getByRole('radio', { name: 'JSON' }));
    await userEvent.click(h.box().getByRole('radio', { name: 'Evidence pack' }));
    await userEvent.click(h.box().getByRole('button', { name: 'Create evidence pack' }));
    await settle();
    expect(h.box().queryByText(clearedFileLine('unresolved'))).toBeNull();
    await userEvent.click(h.box().getByRole('button', { name: 'Download pack' }));
    await settle();
    expect(download).toHaveBeenCalledTimes(2);
  });

  it('has nothing left to clear once another format is picked', async () => {
    const h = await made();
    await userEvent.click(h.box().getByRole('radio', { name: 'JSON' }));
    await h.record.change(OTHER_ALLOWANCE);
    expect(h.box().queryByText(CLEARED_LINE)).toBeNull();
    expect(h.box().queryByText(clearedFileLine('changed', 'pack'))).toBeNull();
  });

  it('saves no pack where the dialog is left while the record is read after it arrived', async () => {
    const answer = deferred<ApiResult<DownloadedFile>>();
    const h = await made({ downloadEvidencePack: () => answer.promise });
    await userEvent.click(h.box().getByRole('button', { name: 'Download pack' }));
    const release = h.record.hold();
    await act(async () => answer.resolve({ ok: true, value: file }));
    await act(async () => cleanup());
    await act(async () => release());
    await settle();
    expect(clicks).not.toHaveBeenCalled();
  });

  it('reads as busy until the arrived pack is judged, not only until it has arrived', async () => {
    const answer = deferred<ApiResult<DownloadedFile>>();
    const h = await made({ downloadEvidencePack: () => answer.promise });
    await userEvent.click(h.box().getByRole('button', { name: 'Download pack' }));
    const release = h.record.hold();
    await act(async () => answer.resolve({ ok: true, value: file }));
    expect(h.box().getByRole('button', { name: PACK_DOWNLOAD_BUSY })).toBeTruthy();
    expect(h.box().queryByRole('button', { name: 'Download pack' })).toBeNull();
    await act(async () => release());
    await settle();
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(h.box().queryByRole('button', { name: PACK_DOWNLOAD_BUSY })).toBeNull();
  });

  it.each([
    ['every item of the view is still there', false, 1],
    ['an item of the view is gone for them', true, 0],
  ])('reads the view by reference for a restricted person before it sends, where %s', async (_name, gone, sent) => {
    const reads = refReads();
    if (gone) reads.remove(shownState('open').visibleGraph().nodes[0]?.ref.stableId ?? '');
    const h = await made({ readRefs: reads.readRefs }, undefined, { restricted: true });
    await settle();
    expect(reads.calls.length).toBeGreaterThan(0);
    expect(h.create).toHaveBeenCalledTimes(sent);
  });

  it('sends nothing when the access changes while the picture is being drawn', async () => {
    const drawn = deferred<Blob>();
    const h = await made({}, () => drawn.promise);
    expect(h.create).not.toHaveBeenCalled();
    await h.record.change(OTHER_ALLOWANCE);
    await act(async () => drawn.resolve(new Blob(['drawing'], { type: 'image/png' })));
    await settle();
    expect(h.create).not.toHaveBeenCalled();
  });

  it.each([
    ['the source has no tag', async (record: ReturnType<typeof heldRecord>) => record.change(undefined)],
    ['the record cannot be read', async (record: ReturnType<typeof heldRecord>) => record.fail()],
  ])('sends nothing while %s after the drawing, says so, and sends on a later press', async (_name, lose) => {
    const drawn = deferred<Blob>();
    const h = await made({}, () => drawn.promise);
    await lose(h.record);
    await act(async () => drawn.resolve(new Blob(['drawing'], { type: 'image/png' })));
    await settle();
    expect(h.create).not.toHaveBeenCalled();
    h.record.restore();
    await h.record.change(TAGS);
    await userEvent.click(h.box().getByRole('button', { name: HELD_RETRY }));
    await settle();
    expect(h.create).toHaveBeenCalledTimes(1);
  });
});

describe('the list of investigations, when access changes', () => {
  const rows = () => rowsOf(2, () => ({ sourceId: 'a' }));
  const list = (tags: () => typeof TAGS | undefined, reads: () => Partial<ApiClient> = () => ({})) => {
    const parts = pagedClient(rows(), [], reads());
    const page = parts.client.listInvestigationPage;
    const listInvestigationPage = vi.fn(async (query: Parameters<ApiClient['listInvestigationPage']>[0]) => {
      const answered = await page(query);
      return answered.ok ? { ok: true as const, value: { ...answered.value, items: answered.value.items.map((item) => under(item, tags())) } } : answered;
    });
    return { client: { ...parts.client, listInvestigationPage }, listInvestigationPage };
  };

  it('is asked for again on a change, and covers its rows while their source has no tag', async () => {
    const state = createClientState();
    let tags: typeof TAGS | undefined = TAGS;
    const { client, listInvestigationPage } = list(() => tags);
    renderApp('/investigations', client, state);
    const record = heldRecord(state);
    await screen.findByRole('link', { name: 'Case 1' });
    const asked = listInvestigationPage.mock.calls.length;
    tags = OTHER_ALLOWANCE;
    await record.change(OTHER_ALLOWANCE);
    expect(listInvestigationPage.mock.calls.length).toBe(asked + 1);
    await record.change(undefined);
    expect(screen.queryByRole('link', { name: 'Case 1' })).toBeNull();
    expect(screen.getAllByRole('button', { name: HELD_RETRY })).toHaveLength(1);
    expect(screen.getByText(`Source source-a · ${UNREACHABLE}`)).toBeTruthy();
    await record.change(OTHER_ALLOWANCE);
    expect(await screen.findByRole('link', { name: 'Case 1' })).toBeTruthy();
  });

  it.each([
    ['the list', '/investigations'],
    ['the deleted list', '/investigations?deleted=1'],
  ])('stands one line for each source in %s where its covered rows stood, and counts no rows then', async (_name, path) => {
    const state = createClientState();
    const gone = path.includes('deleted') ? { deletedAt: '2026-11-01T10:00:00.000Z', purgeAfter: '2026-12-01T10:00:00.000Z' } : {};
    const parts = pagedClient(rowsOf(4, (index) => ({ sourceId: index % 2 === 0 ? 'a' : 'b', sourceAlias: index % 2 === 0 ? 'First' : 'Second', ...gone })), []);
    const page = parts.client.listInvestigationPage;
    const listInvestigationPage: ApiClient['listInvestigationPage'] = async (query) => {
      const answered = await page(query);
      return answered.ok ? { ok: true, value: { ...answered.value, items: answered.value.items.map((item) => under(item, TAGS)) } } : answered;
    };
    renderApp(path, { ...parts.client, listInvestigationPage }, state);
    const record = heldRecord(state, { second: 'b' });
    await screen.findByText('Case 1');
    expect(screen.getByText(showing(4, 4))).toBeTruthy();
    await record.change(undefined);
    expect(screen.queryByText('Case 1')).toBeNull();
    expect(screen.queryByText('Case 3')).toBeNull();
    expect(screen.getByText('Case 2')).toBeTruthy();
    expect(screen.getByText(`First · ${UNREACHABLE}`)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: HELD_RETRY })).toHaveLength(1);
    expect(screen.queryByText(showing(4, 4))).toBeNull();
    await record.changeSecond(undefined);
    expect(screen.getByText(`Second · ${UNREACHABLE}`)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: HELD_RETRY })).toHaveLength(2);
  });

  it('gives a label only under the access it was read under, and reads it again under another', async () => {
    const state = createClientState();
    let access = ACCESS;
    let waiting: Promise<void> | undefined;
    const labelled = pagedClient(rows()).client.readRefs;
    const readRefs = vi.fn(async (request: Parameters<ApiClient['readRefs']>[0]) => {
      const under = access;
      await waiting;
      const answered = await labelled(request);
      return answered.ok ? { ok: true as const, value: { ...answered.value, access: under } } : answered;
    });
    renderApp('/investigations', list(() => TAGS, () => ({ readRefs })).client, state);
    const record = heldRecord(state, { restricted: true });
    await record.readAgain();
    await screen.findAllByText('Label E-1');
    let release = (): void => undefined;
    waiting = new Promise((resolve) => (release = resolve));
    access = 'y'.repeat(43);
    record.moveAccess(access);
    await record.readAgain();
    expect(screen.queryByText('Label E-1')).toBeNull();
    await act(async () => release());
    expect(await screen.findAllByText('Label E-1')).not.toHaveLength(0);
  });

  it('asks again for a page that arrives under access the person has no longer, and asks no source about its rows', async () => {
    const state = createClientState();
    let tags: typeof TAGS = TAGS;
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const readRefs = vi.fn(pagedClient(rows()).client.readRefs);
    const { client, listInvestigationPage } = list(
      () => tags,
      () => ({ readRefs }),
    );
    const answer = listInvestigationPage.getMockImplementation();
    if (answer === undefined) throw new Error('no page to hold back');
    listInvestigationPage.mockImplementationOnce(async (query) => {
      const old = await answer(query);
      await gate;
      return old;
    });
    renderApp('/investigations', client, state);
    const record = heldRecord(state);
    await record.change(OTHER_ALLOWANCE);
    tags = OTHER_ALLOWANCE;
    expect(readRefs).not.toHaveBeenCalled();
    await act(async () => release());
    expect(await screen.findByRole('link', { name: 'Case 1' })).toBeTruthy();
    expect(listInvestigationPage).toHaveBeenCalledTimes(2);
  });

  it('asks record and list once more, and no more, for a page read under access the record does not give', async () => {
    const state = createClientState();
    const { client, listInvestigationPage } = list(() => OTHER_ALLOWANCE);
    const answer = listInvestigationPage.getMockImplementation();
    if (answer === undefined) throw new Error('no page to hold back');
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    listInvestigationPage.mockImplementationOnce(async (query) => {
      await gate;
      return answer(query);
    });
    renderApp('/investigations', client, state);
    const record = heldRecord(state);
    await record.readAgain();
    const before = record.reads();
    await act(async () => release());
    await settle();
    expect(record.reads()).toBe(before + 1);
    expect(listInvestigationPage).toHaveBeenCalledTimes(2);
  });

  it('asks again under another access about a row that was not there under the first', async () => {
    const state = createClientState();
    let access = ACCESS;
    const labelled = pagedClient(rows()).client.readRefs;
    const readRefs = vi.fn(async (request: Parameters<ApiClient['readRefs']>[0]) => {
      const answered = await labelled(request);
      return answered.ok ? { ok: true as const, value: { ...answered.value, nodes: access === ACCESS ? [] : answered.value.nodes, access } } : answered;
    });
    renderApp('/investigations', list(() => TAGS, () => ({ readRefs })).client, state);
    const record = heldRecord(state, { restricted: true });
    await record.readAgain();
    await screen.findByRole('link', { name: 'Case 1' });
    await settle();
    expect(screen.queryByText('Label E-1')).toBeNull();
    access = 'y'.repeat(43);
    record.moveAccess(access);
    await record.readAgain();
    expect(await screen.findAllByText('Label E-1')).not.toHaveLength(0);
  });

  it('keeps the label read under the access of now when an older reading answers after it', async () => {
    const state = createClientState();
    let access = ACCESS;
    let release = (): void => undefined;
    const first = new Promise<void>((resolve) => (release = resolve));
    const labelled = pagedClient(rows()).client.readRefs;
    let calls = 0;
    const readRefs = vi.fn(async (request: Parameters<ApiClient['readRefs']>[0]) => {
      const under = access;
      calls += 1;
      // a reading after the two that count does not answer
      if (calls > 2) return { ok: false as const, failure: { code: 'NETWORK_UNAVAILABLE' as const } };
      if (calls === 1) await first;
      const answered = await labelled(request);
      return answered.ok ? { ok: true as const, value: { ...answered.value, access: under } } : answered;
    });
    renderApp('/investigations', list(() => TAGS, () => ({ readRefs })).client, state);
    const record = heldRecord(state, { restricted: true });
    await record.readAgain();
    await screen.findByRole('link', { name: 'Case 1' });
    access = 'y'.repeat(43);
    record.moveAccess(access);
    await record.readAgain();
    expect(await screen.findAllByText('Label E-1')).not.toHaveLength(0);
    await act(async () => release());
    await settle();
    expect(screen.getAllByText('Label E-1')).not.toHaveLength(0);
  });

  it('takes no more typing while a rename is out', async () => {
    const state = createClientState();
    renderApp('/investigations', list(() => TAGS, () => ({ renameInvestigation: () => new Promise<never>(() => undefined) })).client, state);
    await screen.findByRole('link', { name: 'Case 1' });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Case 1' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const name = () => within(screen.getByRole('dialog')).getByRole('textbox') as HTMLInputElement;
    await userEvent.clear(name());
    await userEvent.type(name(), 'Sent first{Enter}');
    await userEvent.type(name(), ' and more');
    expect(name().value).toBe('Sent first');
  });

  it('keeps a title typed after a rename that was still out, when that one lands', async () => {
    const state = createClientState();
    const answer = deferred<Awaited<ReturnType<ApiClient['renameInvestigation']>>>();
    renderApp('/investigations', list(() => TAGS, () => ({ renameInvestigation: () => answer.promise })).client, state);
    const record = heldRecord(state);
    await screen.findByRole('link', { name: 'Case 1' });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Case 1' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const name = () => within(screen.getByRole('dialog')).getByRole('textbox');
    await userEvent.clear(name());
    await userEvent.type(name(), 'Sent first{Enter}');
    await record.change(undefined);
    await record.change(TAGS);
    await userEvent.clear(name());
    await userEvent.type(name(), 'Typed since');
    await act(async () => answer.resolve({ ok: true, value: { investigation: { title: 'Sent first', version: 2 } } as never }));
    await record.change(undefined);
    await record.change(TAGS);
    expect((name() as HTMLInputElement).value).toBe('Typed since');
  });

  it('keeps a title typed and not sent while its row is covered', async () => {
    const state = createClientState();
    renderApp('/investigations', list(() => TAGS).client, state);
    const record = heldRecord(state);
    await screen.findByRole('link', { name: 'Case 1' });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Case 1' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const name = () => within(screen.getByRole('dialog')).getByRole('textbox');
    await userEvent.clear(name());
    await userEvent.type(name(), 'Typed by hand');
    await record.change(undefined);
    expect(screen.queryByRole('dialog')).toBeNull();
    await record.change(TAGS);
    expect((name() as HTMLInputElement).value).toBe('Typed by hand');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await record.change(undefined);
    await record.change(TAGS);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('the Saved views tab, when access changes', () => {
  /** Two views of source `a`, each answered under the tags the server has now; a source it no longer lists for the person has none. */
  const views = (answer: () => { tags: typeof TAGS | undefined; titles?: (title: string) => string; lost?: boolean }) => {
    const parts = pagedClient(rowsOf(1), viewsOf(2).map((view) => ({ ...view, investigation: { ...view.investigation, sourceId: 'a' } })));
    const read = parts.client.listOwnedViews;
    const listOwnedViews = vi.fn(async (page: Parameters<ApiClient['listOwnedViews']>[0], signal?: AbortSignal) => {
      const answered = await read(page, signal);
      if (!answered.ok) return answered;
      const { tags, titles = (title: string) => title, lost = false } = answer();
      const items = lost ? [] : answered.value.items.map((item) => ({ ...item, investigation: under({ ...item.investigation, title: titles(item.investigation.title) }, tags) }));
      return { ok: true as const, value: { ...answered.value, items, count: { ...answered.value.count, value: items.length } } };
    });
    return { client: { ...parts.client, listOwnedViews }, listOwnedViews };
  };

  const shown = async (client: ApiClient) => {
    const state = createClientState();
    renderApp('/investigations?tab=views', client, state);
    const record = heldRecord(state);
    await screen.findByText('Case 1');
    return record;
  };

  it('covers its rows while their source has no tag, names none of them and says no total', async () => {
    const { client } = views(() => ({ tags: TAGS }));
    const record = await shown(client);
    expect(screen.getByText(showing(2, 2))).toBeTruthy();
    await record.change(undefined);
    expect(document.body.textContent).not.toMatch(/Case [12]|View [12]/);
    expect(screen.getByText(`Source source-a · ${UNREACHABLE}`)).toBeTruthy();
    expect(screen.queryByText(showing(2, 2))).toBeNull();
    await record.change(TAGS);
    expect(screen.getByText('Case 1')).toBeTruthy();
  });

  it('keeps no title it was given before the access narrowed', async () => {
    let now = TAGS;
    let titles = (title: string) => title;
    const { client } = views(() => ({ tags: now, titles }));
    const record = await shown(client);
    now = OTHER_ALLOWANCE;
    titles = () => 'Hidden title';
    await record.change(OTHER_ALLOWANCE);
    expect(await screen.findAllByText('Hidden title')).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(/Case [12]/);
  });

  it('keeps nothing of a source the person lost, also while it is asked for again', async () => {
    let lost = false;
    const { client, listOwnedViews } = views(() => ({ tags: TAGS, lost }));
    const record = await shown(client);
    await userEvent.click(screen.getAllByRole('button', { name: /^Delete / })[0] as HTMLElement);
    expect(screen.getByRole('dialog', { name: 'Delete “View 1” from “Case 1”?' })).toBeTruthy();
    let release = (): void => undefined;
    const waiting = new Promise<void>((resolve) => (release = resolve));
    const answer = listOwnedViews.getMockImplementation();
    if (answer === undefined) throw new Error('the list of views has no answer to give');
    listOwnedViews.mockImplementationOnce(async (page, signal) => {
      await waiting;
      return answer(page, signal);
    });
    lost = true;
    await record.drop();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Case [12]|View [12]/);
    await act(async () => release());
    expect(await screen.findByText(NO_VIEWS)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps a note typed for a delete while its row is covered', async () => {
    const { client } = views(() => ({ tags: TAGS }));
    const record = await shown(client);
    await userEvent.click(screen.getAllByRole('button', { name: /^Delete / })[0] as HTMLElement);
    await userEvent.type(within(screen.getByRole('dialog')).getByRole('textbox'), 'Saved twice');
    await record.change(undefined);
    expect(screen.queryByRole('dialog')).toBeNull();
    await record.change(TAGS);
    expect((within(screen.getByRole('dialog')).getByRole('textbox') as HTMLTextAreaElement).value).toBe('Saved twice');
  });
});

