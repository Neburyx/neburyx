import { configure, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EvidencePackList, EvidencePackListItem, EvidencePackStatus, EvidencePackSummary } from '@neburyx/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ApiClient, ApiResult } from '../api/client.js';
import { renderApp } from '../test-utils.js';
import { pagedClient, rowsOf, viewsOf } from './page-fixtures.js';

beforeAll(() => configure({ reactStrictMode: true }));
afterAll(() => configure({ reactStrictMode: false }));

const packOf = (index: number, over: Partial<EvidencePackListItem> = {}): EvidencePackListItem => ({
  packId: `pack-${String(index).padStart(3, '0')}`,
  investigationId: `0192f000-0000-7000-8000-${String(index).padStart(12, '0')}`,
  title: `Case ${index}`,
  ref: `REF-2026-${1000 + index}`,
  sourceId: 'source-a',
  createdAtUtc: new Date(Date.UTC(2026, 11, 9, 14, 2) - index * 3_600_000).toISOString(),
  createdBy: 'Local user',
  sizeBytes: 412 * 1024,
  signature: 'signed',
  ...over,
});

interface Rig {
  readonly client: ApiClient;
  readonly calls: { status: number; lists: (string | undefined)[] };
}

/** A client whose evidence reads come from `packs` (paged by an offset cursor, `size` to a page) and whose status is `status`. */
function rig(packs: readonly EvidencePackListItem[], status: ApiResult<EvidencePackStatus> = { ok: true, value: { available: true } }, size = 25): Rig {
  const calls: Rig['calls'] = { status: 0, lists: [] };
  const base = pagedClient(rowsOf(2), viewsOf(2)).client;
  const client: ApiClient = {
    ...base,
    evidencePackStatus: async () => (calls.status++, status),
    listEvidencePacks: async (page): Promise<ApiResult<EvidencePackList>> => {
      calls.lists.push(page.cursor);
      const start = page.cursor === undefined ? 0 : Number(page.cursor);
      const items = packs.slice(start, start + size);
      return { ok: true, value: { items, nextCursor: start + size < packs.length ? String(start + size) : null, ...(page.cursor === undefined ? { count: { value: packs.length, quality: 'exact' as const, scope: 'evidence-packs' } } : {}) } };
    },
  };
  return { client, calls };
}

const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.evidence-packs-table tbody tr')];

describe('the Evidence packs tab with packs', () => {
  it('lists the packs with the columns, the chips, the retention text and the foot, and the count in the tab', async () => {
    const packs = [packOf(1, { retentionUntilUtc: '2027-03-08T14:02:00.000Z', sizeBytes: 1_258_291 }), packOf(2, { signature: 'stored-copy-changed' }), packOf(3, { ref: null })];
    renderApp('/investigations?tab=evidence', rig(packs).client);
    await screen.findByRole('button', { name: 'Download the evidence pack of Case 1' });
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Investigation', 'Created (UTC)', 'Created by', 'Size', 'Signature', 'Retention', 'Action']);
    expect(screen.getAllByRole('tab')[2]?.textContent).toBe('Evidence packs (3)');
    expect(rows()).toHaveLength(3);
    expect(rows()[0]?.textContent).toContain('Case 1');
    expect(rows()[0]?.textContent).toContain('REF-2026-1001');
    expect(rows()[0]?.textContent).toContain('9 Dec 2026 13:02 UTC');
    expect(rows()[0]?.textContent).toContain('1.2 MB');
    expect(rows()[0]?.textContent).toContain('Signed');
    expect(rows()[0]?.textContent).toContain('Until 8 Mar 2027 UTC');
    expect(rows()[1]?.textContent).toContain('Stored copy changed');
    expect(rows()[1]?.textContent).toContain('Not available');
    expect(rows()[1]?.querySelector('button.evidence-packs-download')).toBeNull();
    expect(rows()[2]?.textContent).toContain('No expiry set');
    expect(rows()[2]?.textContent).toContain('412 KB');
    expect(screen.getByText('An evidence pack is a signed, point-in-time record of a view. It is not a legal archive. Check one offline with neburyx verify-pack.')).toBeTruthy();
  });

  it('reaches every pack with Show more, keeps the count of the first page and moves the focus to the first new pack', async () => {
    const packs = Array.from({ length: 5 }, (_, index) => packOf(index + 1));
    const { client, calls } = rig(packs, { ok: true, value: { available: true } }, 2);
    renderApp('/investigations?tab=evidence', client);
    const user = userEvent.setup();
    await screen.findByRole('button', { name: 'Open the evidence pack of Case 1' });
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open the evidence pack of Case 3' }));
    expect(screen.getAllByRole('tab')[2]?.textContent).toBe('Evidence packs (5)');
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(calls.lists).toEqual([undefined, '2', '4']);
  });

  it('shows a count that is a lower bound with a plus', async () => {
    const base = rig([packOf(1)]);
    const client: ApiClient = { ...base.client, listEvidencePacks: async () => ({ ok: true, value: { items: [packOf(1)], nextCursor: null, count: { value: 25, quality: 'lowerBound', scope: 'evidence-packs' } } }) };
    renderApp('/investigations?tab=evidence', client);
    await screen.findByRole('button', { name: 'Open the evidence pack of Case 1' });
    expect(screen.getAllByRole('tab')[2]?.textContent).toBe('Evidence packs (25+)');
  });

  it('reloads the first page when a cursor is no longer valid, and keeps the rows when the next page fails, with a retry', async () => {
    const packs = Array.from({ length: 3 }, (_, index) => packOf(index + 1));
    const base = rig(packs, { ok: true, value: { available: true } }, 2);
    let mode: 'ok' | 'stale' | 'down' = 'stale';
    const client: ApiClient = {
      ...base.client,
      listEvidencePacks: async (page, signal) => {
        if (page.cursor !== undefined && mode === 'stale') {
          mode = 'down';
          return { ok: false, failure: { code: 'CURSOR_INVALIDATED', message: 'x', retryable: false, traceId: 't' } };
        }
        if (page.cursor !== undefined && mode === 'down') return { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } };
        return base.client.listEvidencePacks(page, signal);
      },
    };
    renderApp('/investigations?tab=evidence', client);
    const user = userEvent.setup();
    await screen.findByRole('button', { name: 'Open the evidence pack of Case 1' });
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(rows()).toHaveLength(2));
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await screen.findByText('The next evidence packs could not be read.');
    expect(rows()).toHaveLength(2);
    mode = 'ok';
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(rows()).toHaveLength(3));
  });

  it('keeps the title and the header when the first read fails and offers a retry', async () => {
    const base = rig([packOf(1)]);
    let failing = true;
    const client: ApiClient = { ...base.client, listEvidencePacks: async (page, signal) => (failing ? { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } : base.client.listEvidencePacks(page, signal)) };
    renderApp('/investigations?tab=evidence', client);
    const user = userEvent.setup();
    await screen.findByText('The evidence packs could not be read.');
    expect(screen.getAllByRole('tab')[2]?.textContent).toBe('Evidence packs');
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('button', { name: 'Open the evidence pack of Case 1' });
  });

  it('is reached with the arrow keys and Enter on a row action is a real button', async () => {
    renderApp('/investigations', rig([packOf(1)]).client);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: 'Case 1' });
    const tab = screen.getByRole('tab', { name: /Evidence packs/ });
    expect(tab.getAttribute('aria-disabled')).toBeNull();
    tab.focus();
    await user.keyboard('{Enter}');
    const download = await screen.findByRole('button', { name: 'Download the evidence pack of Case 1' });
    expect(download.tagName).toBe('BUTTON');
  });
});

describe('the Evidence packs tab with no packs or no capability', () => {
  it('says there are no packs and what to do, with the header kept', async () => {
    renderApp('/investigations?tab=evidence', rig([]).client);
    expect(await screen.findByText('No evidence packs yet.')).toBeTruthy();
    expect(screen.getByText(/To make one, open an investigation, choose Export, then Evidence pack\./)).toBeTruthy();
    expect(screen.getAllByRole('tab')[2]?.textContent).toBe('Evidence packs (0)');
    expect(screen.getAllByRole('columnheader')).toHaveLength(7);
  });

  it.each([
    ['key-not-configured', 'No signing key is set up, so packs cannot be signed.', 'Ask the person who runs this installation to set it up.'],
    ['store-not-configured', 'No place to keep packs is set up, so packs cannot be kept.', 'Ask the person who runs this installation to set it up.'],
    ['not-configured', 'No signing key and no place to keep packs are set up, so packs cannot be made.', 'Ask the person who runs this installation to set them up.'],
  ] as const)('shows the panel for %s, with the tab announced as not available, and sends no list request', async (reason, sentence, ask) => {
    const { client, calls } = rig([packOf(1)], { ok: true, value: { available: false, reason } });
    renderApp('/investigations?tab=evidence', client);
    expect(await screen.findByText('Evidence packs are not available')).toBeTruthy();
    expect(screen.getByText(sentence)).toBeTruthy();
    expect(screen.getByText(ask)).toBeTruthy();
    expect(screen.getByText('Your investigations, saved views and exports are not affected.')).toBeTruthy();
    expect(screen.getAllByRole('tab')[2]?.textContent).toContain('Evidence packs · not available');
    expect(screen.getByRole('tab', { name: /not available/ }).getAttribute('aria-disabled')).toBe('true');
    expect(calls.lists).toEqual([]);
  });

  it('shows the build sentence and no one to ask for a build without the capability, and no Enterprise wording anywhere', async () => {
    renderApp('/investigations?tab=evidence', rig([], { ok: true, value: { available: false, reason: 'not-in-this-edition' } }).client);
    expect(await screen.findByText('Evidence packs are not available')).toBeTruthy();
    expect(screen.getByText('Evidence packs are not part of this build of Neburyx.')).toBeTruthy();
    expect(screen.queryByText(/Ask the person who runs/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/Enterprise/);
  });

  it('shows a failure with a retry when the status cannot be read, and the tab keeps its name', async () => {
    const base = rig([packOf(1)]);
    let failing = true;
    const client: ApiClient = { ...base.client, evidencePackStatus: async (signal) => (failing ? { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } : base.client.evidencePackStatus(signal)) };
    renderApp('/investigations?tab=evidence', client);
    const user = userEvent.setup();
    await screen.findByText('The evidence packs could not be read.');
    expect(screen.getAllByRole('tab')[2]?.textContent).toBe('Evidence packs');
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('button', { name: 'Open the evidence pack of Case 1' });
  });
});

const summaryOf = (over: Partial<EvidencePackSummary['detail']> = {}): EvidencePackSummary => ({
  status: 'stored',
  packId: 'pack-001',
  investigationId: '0192f000-0000-7000-8000-000000000001',
  sourceId: 'source-a',
  createdAtUtc: '2026-12-09T13:02:00.000Z',
  sizeBytes: 1000,
  sha256: 'c'.repeat(64),
  detail: {
    captured: { entities: 10, relationships: 13, aggregateRelationships: 2, evidenceRecords: 11, queries: { value: 4, quality: 'exact', scope: 'pack-queries' }, maskedFields: 4, viewImage: 'included' },
    evidenceValuesNotShown: ['note', 'attachment_name'],
    serverVersion: '5.26.0',
    absent: [
      { kind: 'not-retrieved', count: { value: 38, quality: 'estimated', scope: 'elements' } },
      { kind: 'partial-read', count: { value: 1, quality: 'exact', scope: 'pack-queries' } },
      { kind: 'evidence-unavailable', count: { value: 2, quality: 'exact', scope: 'pack-evidence' } },
    ],
    ...over,
  },
  manifest: {
    formatVersion: 1,
    signingKeyId: '3f9c2a'.padEnd(64, '0'),
    capturedAtUtc: '2026-12-09T13:02:00Z',
    captureWindow: { from: 'a', to: 'b' },
    counts: { nodes: 10, edges: 15, evidenceRefs: 11 },
    completeness: { partial: false, unavailableEvidenceRefs: [] },
    policy: { redactionProfile: 'investigator' },
    retention: { class: 'customer-default', legalHold: false },
  },
});

function withPackReads(base: Rig, summary: ApiClient['evidencePackSummary'], download: ApiClient['downloadEvidencePack']): ApiClient {
  return { ...base.client, evidencePackSummary: summary, downloadEvidencePack: download };
}

describe('the pack detail drawer and the download', () => {
  it('opens from a row, shows what was captured and what is absent, keeps the record and closes with Escape returning the focus', async () => {
    const base = rig([packOf(1, { retentionUntilUtc: '2027-03-08T14:02:00.000Z' })]);
    renderApp('/investigations?tab=evidence', withPackReads(base, async () => ({ ok: true, value: summaryOf() }), async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE', message: 'x', retryable: true, traceId: 't' } })));
    const user = userEvent.setup();
    const opener = await screen.findByRole('button', { name: 'Open the evidence pack of Case 1' });
    await user.click(opener);
    const drawer = await screen.findByRole('dialog', { name: 'Case 1' });
    expect(await screen.findByText('Read again through your access when the pack was made, with 4 fields masked.')).toBeTruthy();
    expect(drawer.textContent).toContain('Ed25519 · key 3f9c2a · source-a · 5.26.0');
    expect(drawer.textContent).toContain('Aggregate relationships2 · exact');
    expect(drawer.textContent).toContain('Queries recorded4 · exact');
    expect(drawer.textContent).toContain('Evidence values not shown: note, attachment_name.');
    expect(drawer.textContent).toContain('Elements not yet retrieved~38 · estimated');
    expect(drawer.textContent).toContain('Reads cut short1 · exact');
    expect(drawer.textContent).toContain('The view loaded only the first page of some relationships. The source was not asked for the rest.');
    expect(drawer.textContent).toContain('The evidence for this item is not available.');
    expect(drawer.textContent).toContain('Until 8 Mar 2027 UTC');
    expect(drawer.textContent).toContain('c'.repeat(64));
    expect(drawer.textContent).toContain('Check this pack offline: neburyx verify-pack <file> --public-key <file>.');
    expect((screen.getByRole('button', { name: 'Download pack' }) as HTMLButtonElement).disabled).toBe(false);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it('says nothing is absent for a whole view', async () => {
    const base = rig([packOf(1)]);
    renderApp('/investigations?tab=evidence', withPackReads(base, async () => ({ ok: true, value: summaryOf({ absent: [], evidenceValuesNotShown: [] }) }), base.client.downloadEvidencePack));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Open the evidence pack of Case 1' }));
    expect(await screen.findByText('Nothing is absent. Every element the view held was captured.')).toBeTruthy();
    expect(screen.queryByText(/Evidence values not shown/)).toBeNull();
  });

  it('shows a changed pack with the banner, no lists, a disabled download and no read of the pack', async () => {
    const base = rig([packOf(1, { signature: 'stored-copy-changed' })]);
    const summary = vi.fn(async () => ({ ok: true as const, value: summaryOf() }));
    renderApp('/investigations?tab=evidence', withPackReads(base, summary, base.client.downloadEvidencePack));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Open the evidence pack of Case 1' }));
    const drawer = await screen.findByRole('dialog');
    expect(drawer.textContent).toContain('This pack cannot be downloaded.');
    expect(drawer.textContent).not.toContain('Captured');
    expect((screen.getByRole('button', { name: 'Download pack' }) as HTMLButtonElement).disabled).toBe(true);
    expect(summary).not.toHaveBeenCalled();
  });

  it('turns a pack the server finds damaged into a changed one, in the drawer and in the list', async () => {
    const base = rig([packOf(1)]);
    renderApp('/investigations?tab=evidence', withPackReads(base, async () => ({ ok: false, failure: { code: 'EVIDENCE_PACK_DAMAGED', message: 'x', retryable: false, traceId: 't' } }), base.client.downloadEvidencePack));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Open the evidence pack of Case 1' }));
    expect(await screen.findByText('This pack cannot be downloaded.')).toBeTruthy();
    expect(rows()[0]?.textContent).toContain('Stored copy changed');
  });

  it('shows a failed read with a retry', async () => {
    const base = rig([packOf(1)]);
    let failing = true;
    renderApp('/investigations?tab=evidence', withPackReads(base, async () => (failing ? { ok: false, failure: { code: 'NETWORK_UNAVAILABLE', message: 'x', retryable: true, traceId: 't' } } : { ok: true, value: summaryOf() }), base.client.downloadEvidencePack));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Open the evidence pack of Case 1' }));
    await screen.findByText('The pack could not be read.');
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('Captured');
  });

  it('downloads from a row and from the drawer, and says why when the download is refused', async () => {
    const base = rig([packOf(1)]);
    let calls = 0;
    const download = async () => {
      calls += 1;
      return calls === 1 ? ({ ok: true, value: { blob: new Blob(['zip']), filename: 'evidence-pack-pack-001.zip' } } as const) : ({ ok: false, failure: { code: 'ACCESS_DENIED', message: 'Your access changed since this pack was made, so it cannot be downloaded.', retryable: false, traceId: 't', details: { reason: 'pack-access-changed' } } } as const);
    };
    const created = vi.fn(() => 'blob:x');
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: () => undefined });
    renderApp('/investigations?tab=evidence', withPackReads(base, async () => ({ ok: true, value: summaryOf() }), download));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Download the evidence pack of Case 1' }));
    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Open the evidence pack of Case 1' }));
    await screen.findByText('Captured');
    await user.click(screen.getByRole('button', { name: 'Download pack' }));
    expect(await screen.findByText('The pack could not be downloaded.')).toBeTruthy();
    expect(calls).toBe(2);
  });

  it('closes the drawer and reads the list again when the pack is no longer there', async () => {
    const base = rig([packOf(1)]);
    renderApp('/investigations?tab=evidence', withPackReads(base, async () => ({ ok: false, failure: { code: 'NOT_FOUND', message: 'x', retryable: false, traceId: 't' } }), base.client.downloadEvidencePack));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Open the evidence pack of Case 1' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(base.calls.lists.length).toBeGreaterThan(1));
  });

  it('puts the focus on the first pack that is left when the list read again no longer holds the pack the drawer was opened from', async () => {
    const base = rig([packOf(1)]);
    let reads = 0;
    const client: ApiClient = { ...base.client, listEvidencePacks: async (page) => (reads++ === 0 ? base.client.listEvidencePacks(page) : { ok: true, value: { items: [packOf(2)], nextCursor: null } }) };
    renderApp('/investigations?tab=evidence', withPackReads({ ...base, client }, async () => ({ ok: false, failure: { code: 'NOT_FOUND', message: 'x', retryable: false, traceId: 't' } }), base.client.downloadEvidencePack));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Open the evidence pack of Case 1' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const left = await screen.findByRole('button', { name: 'Open the evidence pack of Case 2' });
    await waitFor(() => expect(document.activeElement).toBe(left));
  });

  it('offers no download when the access to the pack changed', async () => {
    const base = rig([packOf(1)]);
    renderApp('/investigations?tab=evidence', withPackReads(base, async () => ({ ok: false, failure: { code: 'ACCESS_DENIED', message: 'Your access changed.', retryable: false, traceId: 't', details: { reason: 'pack-access-changed' } } }), base.client.downloadEvidencePack));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Open the evidence pack of Case 1' }));
    await screen.findByText('The pack could not be read.');
    expect((screen.getByRole('button', { name: 'Download pack' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('sends one download for a double click and disables the other controls while it is out', async () => {
    const base = rig([packOf(1)]);
    let release: () => void = () => undefined;
    const download = vi.fn(() => new Promise<{ ok: true; value: { blob: Blob; filename: string } }>((resolve) => (release = () => resolve({ ok: true, value: { blob: new Blob(['z']), filename: 'evidence-pack-pack-001.zip' } }))));
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
    renderApp('/investigations?tab=evidence', withPackReads(base, async () => ({ ok: true, value: summaryOf() }), download));
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: 'Download the evidence pack of Case 1' });
    await user.dblClick(button);
    expect(download).toHaveBeenCalledTimes(1);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    release();
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  });

  it('keeps Show more for an empty page that still has a cursor', async () => {
    const base = rig([packOf(1)]);
    const client: ApiClient = { ...base.client, listEvidencePacks: async () => ({ ok: true, value: { items: [], nextCursor: 'more', count: { value: 0, quality: 'lowerBound', scope: 'evidence-packs' } } }) };
    renderApp('/investigations?tab=evidence', client);
    expect(await screen.findByRole('button', { name: 'Show more' })).toBeTruthy();
    expect(screen.queryByText('No evidence packs yet.')).toBeNull();
  });
});
