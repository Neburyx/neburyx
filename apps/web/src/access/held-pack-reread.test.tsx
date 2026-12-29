import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EvidencePackList, EvidencePackListItem, EvidencePackSummary } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient, ApiResult } from '../api/client.js';
import { InvestigationsPage } from '../investigations-page/investigations-page.js';
import { pagedClient, rowsOf, viewsOf } from '../investigations-page/page-fixtures.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS, under } from './held-kit.js';

afterEach(cleanup);

const settle = async (): Promise<void> => act(async () => undefined);
const INVESTIGATION = '0192f000-0000-7000-8000-000000000001';
const ITEM: EvidencePackListItem = { packId: 'pack-1', investigationId: INVESTIGATION, title: 'Case about a source value', ref: null, sourceId: 'a', createdAtUtc: '2026-12-09T14:02:00.000Z', createdBy: 'Local user', sizeBytes: 1000, signature: 'signed' };

/** A pack's detail that names one value it does not show, so that two readings can be told apart. */
const summaryNaming = (value: string): EvidencePackSummary => ({
  status: 'stored',
  packId: ITEM.packId,
  investigationId: INVESTIGATION,
  sourceId: 'a',
  createdAtUtc: ITEM.createdAtUtc,
  sizeBytes: 1000,
  sha256: 'c'.repeat(64),
  detail: {
    captured: { entities: 10, relationships: 13, aggregateRelationships: 0, evidenceRecords: 11, queries: { value: 4, quality: 'exact', scope: 'pack-queries' }, maskedFields: 0, viewImage: 'included' },
    evidenceValuesNotShown: [value],
    serverVersion: '5.26.0',
    absent: [],
  },
  manifest: {
    formatVersion: 1,
    signingKeyId: 'f'.repeat(64),
    capturedAtUtc: ITEM.createdAtUtc,
    captureWindow: { from: 'a', to: 'b' },
    counts: { nodes: 10, edges: 13, evidenceRefs: 11 },
    completeness: { partial: false, unavailableEvidenceRefs: [] },
    policy: { redactionProfile: 'investigator' },
    retention: { class: 'customer-default', legalHold: false },
  },
});

/** The Evidence packs tab with the drawer of its one pack open. */
async function openPack(restricted: boolean) {
  const state = createClientState();
  let tags = TAGS;
  let value = 'read-first';
  let waiting: Promise<void> | undefined;
  const lists = vi.fn(async (): Promise<ApiResult<EvidencePackList>> => ({ ok: true, value: { items: [under(ITEM, tags)], nextCursor: null, count: { value: 1, quality: 'exact', scope: 'evidence-packs' } } }));
  const summaries = vi.fn(async (): Promise<ApiResult<EvidencePackSummary>> => {
    const answer = under(summaryNaming(value), tags);
    await waiting;
    return { ok: true, value: answer };
  });
  const client: ApiClient = { ...pagedClient(rowsOf(1), viewsOf(1)).client, evidencePackStatus: async () => ({ ok: true, value: { available: true } }), listEvidencePacks: lists, evidencePackSummary: summaries };
  const record = heldRecord(state, { restricted });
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
  await userEvent.click(await screen.findByRole('button', { name: `Open the evidence pack of ${ITEM.title}` }));
  await within(screen.getByRole('dialog')).findByText(/read-first/);
  return {
    record,
    lists,
    summaries,
    next(named: string, held = tags): void {
      value = named;
      tags = held;
    },
    hold(): () => Promise<void> {
      let release = (): void => undefined;
      waiting = new Promise((resolve) => (release = resolve));
      return async () => {
        await act(async () => release());
      };
    },
  };
}

const onPage = (value: string) => screen.queryByText(new RegExp(value));

describe('an open evidence pack', () => {
  it('is read from the server again before it is drawn again, for a person a type is hidden from', async () => {
    const h = await openPack(true);
    h.record.fail();
    await h.record.readAgain();
    expect(onPage('read-first')).toBeNull();
    h.next('read-now');
    const release = h.hold();
    h.record.restore();
    await h.record.readAgain();
    expect(h.summaries).toHaveBeenCalledTimes(2);
    expect(onPage('read-first')).toBeNull();
    await release();
    expect(await screen.findByText(/read-now/)).toBeTruthy();
    expect(onPage('read-first')).toBeNull();
  });

  it.each([
    ['another allowance', OTHER_ALLOWANCE],
    ['another identity', OTHER_IDENTITY],
  ])('is dropped, and its list and itself read again, after %s', async (_name, tags) => {
    const h = await openPack(false);
    const listed = h.lists.mock.calls.length;
    h.next('read-now', tags);
    const release = h.hold();
    await h.record.change(tags);
    expect(h.lists.mock.calls.length).toBe(listed + 1);
    expect(h.summaries).toHaveBeenCalledTimes(2);
    expect(onPage('read-first')).toBeNull();
    await release();
    expect(await screen.findByText(/read-now/)).toBeTruthy();
    expect(onPage('read-first')).toBeNull();
  });
});
