// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import type { EvidencePackListItem, EvidencePackSummary } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { InvestigationsPage } from '../investigations-page/investigations-page.js';
import { pagedClient, rowsOf, viewsOf } from '../investigations-page/page-fixtures.js';
import { shownState } from '../lifecycle/harness.js';
import { registerInvestigationMenu } from '../lifecycle/register-menu.js';
import { settle } from '../patterns/patterns-kit.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { me, renderApp, source } from '../test-utils.js';
import { registerBuiltInSlots } from '../workspace/built-in-slots.js';
import { createSlotRegistry } from '../workspace/slots.js';
import { HELD_RETRY } from './copy.js';
import { heldRecord, TAGS, under } from './held-kit.js';

const UNAVAILABLE = 'The source did not answer. Try again shortly.';
const TITLE = 'Suspicious linked accounts';

afterEach(cleanup);

describe('a dialog of the workspace left open while its source has no tag', () => {
  it('takes out of the document what the Rename dialog drew, says the source is unavailable in its place, and gives the same field back', async () => {
    const state = shownState('open', 3, TITLE);
    const slots = createSlotRegistry();
    registerBuiltInSlots(slots);
    const client = fakeClient({ getMe: async () => ({ ok: true, value: me() }), getSources: async () => ({ ok: true, value: { items: [source('demo')], nextCursor: null } }) });
    registerInvestigationMenu(slots, client);
    renderApp('/explore', client, state, slots);
    const record = heldRecord(state, { sourceId: 'demo' });
    await record.readAgain();
    await settle();
    await userEvent.click(screen.getByRole('button', { name: 'Investigation menu' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const name = within(screen.getByRole('dialog')).getByRole<HTMLInputElement>('textbox');
    await userEvent.type(name, ' since');
    expect(name.value).toBe(`${TITLE} since`);

    await record.change(undefined);
    await settle();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(within(screen.getByRole('dialog')).getByText(UNAVAILABLE)).toBeTruthy();
    expect(document.body.innerHTML).not.toContain(TITLE);

    await record.change(TAGS);
    await settle();
    expect(within(screen.getByRole('dialog')).getByRole('textbox')).toBe(name);
    expect(name.value).toBe(`${TITLE} since`);
  });
});

describe('the drawer of an evidence pack left open while its source has no tag', () => {
  const item: EvidencePackListItem = { packId: 'pack-1', investigationId: '0192f000-0000-7000-8000-000000000001', title: 'Case about a source value', ref: null, sourceId: 'a', createdAtUtc: '2026-12-09T14:02:00.000Z', createdBy: 'Local user', sizeBytes: 1000, signature: 'signed' };
  const summary: EvidencePackSummary = {
    status: 'stored',
    packId: 'pack-1',
    investigationId: item.investigationId,
    sourceId: 'a',
    createdAtUtc: item.createdAtUtc,
    sizeBytes: 1000,
    sha256: 'c'.repeat(64),
    detail: {
      captured: { entities: 10, relationships: 13, aggregateRelationships: 0, evidenceRecords: 11, queries: { value: 4, quality: 'exact', scope: 'pack-queries' }, maskedFields: 0, viewImage: 'included' },
      evidenceValuesNotShown: ['attachment_name'],
      serverVersion: '5.26.0',
      absent: [],
    },
    manifest: { formatVersion: 1, signingKeyId: '3f9c2a'.padEnd(64, '0'), capturedAtUtc: '2026-12-09T13:02:00Z', captureWindow: { from: 'a', to: 'b' }, counts: { nodes: 10, edges: 13, evidenceRefs: 11 }, completeness: { partial: false, unavailableEvidenceRefs: [] }, policy: { redactionProfile: 'investigator' }, retention: { class: 'customer-default', legalHold: false } },
  };

  it('holds neither the title nor what was captured, and says the source is unavailable in the drawer', async () => {
    const state = createClientState();
    const client = {
      ...pagedClient(rowsOf(1), viewsOf(1)).client,
      evidencePackStatus: async () => ({ ok: true as const, value: { available: true as const } }),
      listEvidencePacks: async () => ({ ok: true as const, value: { items: [under(item, TAGS)], nextCursor: null, count: { value: 1, quality: 'exact' as const, scope: 'evidence-packs' as const } } }),
      evidencePackSummary: async () => ({ ok: true as const, value: under(summary, TAGS) }),
    };
    const record = heldRecord(state, { sourceId: 'a' });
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
    await userEvent.click(await screen.findByRole('button', { name: `Open the evidence pack of ${item.title}` }));
    await screen.findByText(/attachment_name/);
    const drawer = () => screen.getByRole('dialog');
    expect(drawer().textContent).toContain(item.title);

    await record.change(undefined);
    await settle();
    expect(drawer().textContent).not.toContain(item.title);
    expect(drawer().textContent).not.toContain('attachment_name');
    expect(drawer().textContent).not.toContain('5.26.0');
    expect(within(drawer()).getByRole('button', { name: HELD_RETRY })).toBeTruthy();

    await record.change(TAGS);
    await settle();
    expect(await screen.findByText(/attachment_name/)).toBeTruthy();
    expect(within(drawer()).queryByRole('button', { name: HELD_RETRY })).toBeNull();
  });
});
