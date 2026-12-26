import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import type { CreateExportResponse, EvidencePackList, EvidencePackListItem, InvestigationListResponse } from '@neburyx/contracts';
import type { ApiResult, DownloadedFile } from '../api/client.js';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { BannerProvider } from '../banner/banner-context.js';
import { createBannerController } from '../banner/banner-controller.js';
import { renderExport, shownState } from '../exports/harness.js';
import { InvestigationsPage } from '../investigations-page/investigations-page.js';
import { pagedClient, rowsOf, viewsOf } from '../investigations-page/page-fixtures.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { renderApp } from '../test-utils.js';
import { shownColumns } from '../table/columns.js';
import { entityRows } from '../table/row-model.js';
import { packEdge, packNode, packOf, PACKS } from '../table/table-kit.js';
import type { ListedTable } from '../table/table-csv.js';
import { TableCsvAnnouncer, TableCsvSection } from '../table/table-csv-section.js';
import { CLEARED_LINE, HELD_RETRY, UNCHECKED_LINE } from './copy.js';
import { heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS } from './held-kit.js';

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
    renderExport(state, { createExport: () => ok(RECORD), downloadExport: downloads, evidencePackStatus: () => ok({ available: false, reason: 'not-configured' }) }, undefined, record.shell);
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Download/ }));
    await settle();
    expect(downloads).toHaveBeenCalledTimes(1);
    const arrive = async (): Promise<void> => {
      await act(async () => answer.resolve({ ok: true, value: file }));
    };
    return { record, arrive, downloads };
  }

  it('saves what arrives under the same tags', async () => {
    const h = await dialog();
    await h.arrive();
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['another allowance', OTHER_ALLOWANCE, CLEARED_LINE],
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

  it('offers nothing while the record cannot be read', async () => {
    const h = await dialog();
    h.record.fail();
    await h.record.readAgain();
    await h.arrive();
    expect(clicks).not.toHaveBeenCalled();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: HELD_RETRY })).toBeTruthy();
  });
});

describe('a ready table file, when access changes', () => {
  const pack = packOf(PACKS[0]);
  const [first] = pack.types;
  const a = packNode('A-1', first.type);
  const b = packNode('A-2', first.type);
  const edges = [packEdge('L-1', a, b, '2026-10-05T09:30:00Z')];
  const listed: ListedTable = { tab: 'entities', columns: shownColumns('entities', { entities: {}, relationships: {} }), entityRows: entityRows([a, b], edges, pack.profile), relationshipRows: [], shownRows: 2, loaded: { nodes: [a, b], edges }, profile: pack.profile, sourceName: 'Source A' };

  async function ready({ untagged = false } = {}) {
    savingSpy();
    const state = shownState('open');
    act(() => {
      state.presentation.setTableOpen(true);
      state.presentation.setTableColumnsOpen(true);
    });
    const record = heldRecord(state, { sourceId: 'demo' });
    await settle();
    if (untagged) await record.change(undefined);
    const downloads = vi.fn(() => ok(file));
    render(
      <ClientStateProvider state={state}>
        <ApiClientProvider client={fakeClient({ createExport: () => ok(RECORD), downloadExport: downloads })}>
          <BannerProvider controller={createBannerController()}>
            <TableCsvSection listed={listed} />
            <TableCsvAnnouncer />
          </BannerProvider>
        </ApiClientProvider>
      </ClientStateProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    return { record, downloads, link: () => screen.queryByRole('button', { name: 'Download CSV' }) };
  }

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

  async function page() {
    const state = createClientState();
    const lists = vi.fn(() => ok<EvidencePackList>({ items: [item], nextCursor: null, count: { value: 1, quality: 'exact', scope: 'evidence-packs' } }));
    const client = { ...pagedClient(rowsOf(1), viewsOf(1)).client, evidencePackStatus: () => ok({ available: true as const }), listEvidencePacks: lists };
    const record = heldRecord(state);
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
    return { record, lists };
  }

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
  const read = async (): Promise<ApiResult<InvestigationListResponse>> => {
    const answered = await pagedClient(rowsOf(1), viewsOf(1)).client.listInvestigations(5);
    return answered.ok ? { ok: true, value: { ...answered.value, items: rowsOf(1).map((item) => ({ ...item, title: TITLE, sourceId: 'a' })) } } : answered;
  };

  it('are dropped and asked for again on a change, and not offered while the source has no tag', async () => {
    const state = createClientState();
    const lists = vi.fn(read);
    renderApp('/', fakeClient({ listInvestigations: lists }), state);
    const record = heldRecord(state);
    await screen.findByText(TITLE);
    const before = lists.mock.calls.length;
    await record.change(OTHER_ALLOWANCE);
    expect(lists.mock.calls.length).toBe(before + 1);
    await record.change(undefined);
    expect(screen.queryByText(TITLE)).toBeNull();
    await record.change(OTHER_ALLOWANCE);
    expect(await screen.findByText(TITLE)).toBeTruthy();
    expect(screen.queryByText(UNCHECKED_LINE)).toBeNull();
  });
});
