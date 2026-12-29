import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EvidencePackList, EvidencePackListItem, EvidencePackSummary } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient, ApiResult, DownloadedFile } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { BannerProvider } from '../banner/banner-context.js';
import { createBannerController } from '../banner/banner-controller.js';
import { clearedFileLine } from '../exports/copy.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { renderExport, shownState } from '../exports/harness.js';
import { InvestigationsPage } from '../investigations-page/investigations-page.js';
import { pagedClient, rowsOf, viewsOf } from '../investigations-page/page-fixtures.js';
import { found } from '../lookup/lookup-fixtures.js';
import { LookupPanelContent } from '../lookup/lookup-panel-content.js';
import { createLookupStore } from '../lookup/lookup-store.js';
import { builderWorkspace, openBuilder } from '../patterns/builder/builder-kit.js';
import { definitionOk, PREVIEW, settle } from '../patterns/patterns-kit.js';
import { afterDebounce, ran, runButton } from '../patterns/run/run-kit.js';
import type { ClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { elementKey } from '../state/keys.js';
import { key } from '../state/test-data.js';
import { shownColumns } from '../table/columns.js';
import { entityRows } from '../table/row-model.js';
import type { ListedTable } from '../table/table-csv.js';
import { TableCsvAnnouncer, TableCsvSection } from '../table/table-csv-section.js';
import { packNode, packOf, PACKS } from '../table/table-kit.js';
import { me } from '../test-utils.js';
import { typedNode } from '../workspace/filters-kit.js';
import { hold } from './gate.js';
import { heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS, under } from './held-kit.js';

vi.mock('../exports/picture.js', async (original) => ({ ...(await original<typeof import('../exports/picture.js')>()), composePicture: async () => new Blob(['final'], { type: 'image/png' }) }));

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const NOTES = 'Notes the person wrote.';

const DROPS = [
  ['another allowance', OTHER_ALLOWANCE],
  ['another identity', OTHER_IDENTITY],
] as const;

/** A draft with notes and a pinned entity, written by the sync from here on. */
function drafted(state: ClientState, client: Parameters<typeof draftSyncOf>[1], investigationId: string) {
  const nodeRef = state.investigation.getState().nodeRefs[0];
  if (nodeRef === undefined) throw new Error('the investigation holds nothing');
  state.replacePins([elementKey(nodeRef)]);
  const sync = draftSyncOf(state, client);
  sync.adopt(investigationId, { version: 4, notes: NOTES, basedOnViewId: null, writable: true });
  const investigation = state.investigation.getState();
  const pins = [...state.presentation.view.getState().pins];
  return {
    expectKept(): void {
      sync.flush();
      expect(state.investigation.getState().nodeRefs).toEqual(investigation.nodeRefs);
      expect(state.investigation.getState().edgeRefs).toEqual(investigation.edgeRefs);
      expect([...state.presentation.view.getState().pins]).toEqual(pins);
      expect(sync.stateOf(investigationId)).toEqual({ version: 4, notes: NOTES, basedOnViewId: null });
      expect(sync.needsSettle()).toBe(false);
    },
  };
}

describe('the person’s own work, when a pattern result is dropped', () => {
  it.each(DROPS)('keeps the draft, the saved patterns and the pattern as built after %s', async (_name, tags) => {
    let held = TAGS;
    const signedIn = me({ identityMode: 'user_based', sources: [under({ sourceId: 'a', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true }, TAGS)] });
    const nodes = [typedNode('x-1', 'n-a'), typedNode('x-2', 'n-a')];
    const kit = await builderWorkspace({
      me: signedIn,
      nodes,
      opened: { entityType: 'n-a', stableId: 'x-1' },
      preview: async () => ({ ok: true, value: under({ status: 'ok', preview: PREVIEW }, held) }),
      runDefinition: async () => ({ ok: true, value: under(definitionOk(['acc-2']), held) }),
    });
    const seed = { ...key('a'), mask: false };
    await act(async () => {
      kit.state.show(
        { id: 'inv-1', sourceId: 'a', record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 4, save: { kind: 'unsaved' }, sourceState: 'available', startingEntity: { entityType: 'n-a', stableId: 'x-1' } }, resultKeys: [seed], nodeRefs: nodes.map((node) => node.ref), edgeRefs: [] },
        [{ key: seed, result: { sourceId: 'a', nodes, edges: [] } }],
      );
    });
    await settle();
    const saveDraft = vi.spyOn(kit.client, 'saveDraft');
    const draft = drafted(kit.state, kit.client, 'inv-1');
    const record = heldRecord(kit.state);
    await settle();
    await openBuilder();
    await ran();
    expect(screen.getByRole('button', { name: 'Edit pattern' })).toBeTruthy();

    held = tags;
    await record.change(tags);
    await settle();
    expect(screen.queryByRole('button', { name: 'Edit pattern' })).toBeNull();
    draft.expectKept();
    expect(saveDraft).not.toHaveBeenCalled();
    expect(kit.patternCalls.map((call) => call.method).filter((method) => method !== 'listPatterns')).toEqual([]);
    expect(kit.definitionRuns).toHaveLength(1);
    // the pattern is still the one that was built: back in the editor, it previews and runs as it was
    await userEvent.click(screen.getByRole('button', { name: /Edit$/ }));
    await afterDebounce();
    await userEvent.click(screen.getByRole('button', { name: /^Preview/ }));
    await settle();
    await userEvent.click(runButton());
    await settle();
    expect(kit.definitionRuns).toHaveLength(2);
    expect(kit.definitionRuns[1]?.request.definition).toEqual(kit.definitionRuns[0]?.request.definition);
  });
});

describe('the person’s own work, when the export dialog drops a made pack', () => {
  it.each(DROPS)('keeps the draft after %s', async (_name, tags) => {
    const state = shownState('open');
    const record = heldRecord(state, { sourceId: 'demo' });
    await settle();
    const saveDraft = vi.fn();
    const investigationId = state.investigation.getState().id as string;
    const rendered = renderExport(state, { saveDraft, evidencePackStatus: async () => ({ ok: true, value: { available: true } }), createEvidencePack: async () => ({ ok: true, value: under({ packId: 'pack-1', sha256: 'a'.repeat(64), sizeBytes: 1200, createdAtUtc: '2026-12-11T10:15:00.000Z' }, TAGS) }) }, undefined, record.shell);
    const draft = drafted(state, rendered.client, investigationId);
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    const box = within(screen.getByRole('dialog'));
    await userEvent.click(box.getByRole('radio', { name: 'Evidence pack' }));
    await userEvent.click(box.getByRole('button', { name: 'Create evidence pack' }));
    await settle();
    expect(box.getByText('Evidence pack created.')).toBeTruthy();

    await record.change(tags);
    await settle();
    expect(box.queryByText('Evidence pack created.')).toBeNull();
    draft.expectKept();
    expect(saveDraft).not.toHaveBeenCalled();
  });
});

/** An open pack's detail that names one value it does not show, so that two readings can be told apart. */
const summaryNaming = (item: EvidencePackListItem, value: string): EvidencePackSummary => ({
  status: 'stored',
  packId: item.packId,
  investigationId: item.investigationId,
  sourceId: item.sourceId,
  createdAtUtc: item.createdAtUtc,
  sizeBytes: item.sizeBytes,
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
    capturedAtUtc: item.createdAtUtc,
    captureWindow: { from: 'a', to: 'b' },
    counts: { nodes: 10, edges: 13, evidenceRefs: 11 },
    completeness: { partial: false, unavailableEvidenceRefs: [] },
    policy: { redactionProfile: 'investigator' },
    retention: { class: 'customer-default', legalHold: false },
  },
});

const CREATED = { id: '11111111-1111-4111-8111-111111111111', status: 'ready', format: 'json', filename: 'view.json', sizeBytes: 2, createdAt: '2026-11-27T10:15:00.000Z', expiresAt: '2030-11-27T10:15:00.000Z' } as const;
const FILE: DownloadedFile = { blob: new Blob(['{}']), filename: 'view.json' };

/** A record of the person over the source of the shown investigation, and the draft of that investigation. */
async function withDraft(client: Partial<ApiClient> = {}) {
  const state = shownState('open');
  const record = heldRecord(state, { sourceId: 'demo' });
  await settle();
  const saveDraft = vi.fn();
  const investigationId = state.investigation.getState().id as string;
  const draft = drafted(state, fakeClient({ saveDraft, ...client }), investigationId);
  const expectUntouched = (): void => {
    draft.expectKept();
    expect(saveDraft).not.toHaveBeenCalled();
  };
  return { state, record, investigationId, expectUntouched };
}

describe('the person’s own work, when a file, a lookup result or a list of packs is dropped', () => {
  it.each(DROPS)('keeps the draft when a file the export dialog waits for is discarded after %s', async (name, tags) => {
    const { state, record, expectUntouched } = await withDraft();
    let arrive: (value: ApiResult<DownloadedFile>) => void = () => undefined;
    const download = vi.fn(() => new Promise<ApiResult<DownloadedFile>>((resolve) => (arrive = resolve)));
    renderExport(state, { createExport: async () => ({ ok: true, value: under(CREATED, TAGS) }), downloadExport: download, evidencePackStatus: async () => ({ ok: true, value: { available: false, reason: 'not-configured' } }) }, undefined, record.shell);
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Download/ }));
    await settle();
    expect(download).toHaveBeenCalledTimes(1);

    await record.change(tags);
    await act(async () => arrive({ ok: true, value: FILE }));
    await settle();
    expect(within(screen.getByRole('dialog')).getByText(clearedFileLine(name === 'another allowance' ? 'changed' : 'repointed', 'file'))).toBeTruthy();
    expectUntouched();
  });

  it.each(DROPS)('keeps the draft when a ready table file is dropped after %s', async (_name, tags) => {
    const { state, record, expectUntouched } = await withDraft();
    act(() => {
      state.presentation.setTableOpen(true);
      state.presentation.setTableColumnsOpen(true);
    });
    const pack = packOf(PACKS[0]);
    const node = packNode('A-1', pack.types[0].type);
    const listed: ListedTable = { tab: 'entities', columns: shownColumns('entities', { entities: {}, relationships: {} }), entityRows: entityRows([node], [], pack.profile), relationshipRows: [], shownRows: 1, loaded: { nodes: [node], edges: [] }, profile: pack.profile, sourceName: 'Source A' };
    render(
      <ClientStateProvider state={state}>
        <ApiClientProvider client={fakeClient({ createExport: async () => ({ ok: true, value: under(CREATED, TAGS) }) })}>
          <BannerProvider controller={createBannerController()}>
            <TableCsvSection listed={listed} />
            <TableCsvAnnouncer />
          </BannerProvider>
        </ApiClientProvider>
      </ClientStateProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Export table (CSV)' }));
    await settle();
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeTruthy();

    await record.change(tags);
    await settle();
    expect(screen.queryByRole('button', { name: 'Download CSV' })).toBeNull();
    expectUntouched();
  });

  it.each(DROPS)('keeps the draft when a lookup result is dropped after %s', async (_name, tags) => {
    const { state, record, expectUntouched } = await withDraft();
    const store = createLookupStore();
    const answer = found();
    const result = { subject: 'Jordan Lee (synthetic)', destination: answer.destination, confirmedAt: '2026-12-05T10:00:00.000Z', parameterNames: ['name'], outcome: { kind: 'answer' as const, answer } };
    const named = { refs: { entities: [], edges: [], aggregates: [], derived: [] }, mask: false };
    store.showPanel({ kind: 'answer', held: hold({ sourceId: 'demo', under: TAGS }, result, { named, fresh: true }) });
    render(
      <ApiClientProvider client={fakeClient({})}>
        <ClientStateProvider state={state}>{record.within(<LookupPanelContent store={store} />)}</ClientStateProvider>
      </ApiClientProvider>,
    );
    expect(screen.getByRole('region', { name: /^Item 1\b/ })).toBeTruthy();

    await record.change(tags);
    await settle();
    expect(screen.queryByRole('region', { name: /^Item 1\b/ })).toBeNull();
    expectUntouched();
  });

  it.each(DROPS)('keeps the draft when the list of packs and the open pack are dropped and read again after %s', async (_name, tags) => {
    const { state, record, investigationId, expectUntouched } = await withDraft();
    const item: EvidencePackListItem = { packId: 'pack-1', investigationId, title: 'Case about a source value', ref: null, sourceId: 'demo', createdAtUtc: '2026-12-09T14:02:00.000Z', createdBy: 'Local user', sizeBytes: 1000, signature: 'signed' };
    let held = TAGS;
    const lists = vi.fn(async (): Promise<ApiResult<EvidencePackList>> => ({ ok: true, value: { items: [under(item, held)], nextCursor: null, count: { value: 1, quality: 'exact', scope: 'evidence-packs' } } }));
    let value = 'read-first';
    const summaries = vi.fn(async (): Promise<ApiResult<EvidencePackSummary>> => ({ ok: true, value: under(summaryNaming(item, value), held) }));
    const client: ApiClient = { ...pagedClient(rowsOf(1), viewsOf(1)).client, evidencePackStatus: async () => ({ ok: true, value: { available: true } }), listEvidencePacks: lists, evidencePackSummary: summaries };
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
    expect(await within(screen.getByRole('dialog')).findByText(/read-first/)).toBeTruthy();
    const listed = lists.mock.calls.length;

    held = tags;
    value = 'read-again';
    await record.change(tags);
    await settle();
    expect(screen.queryByText(/read-first/)).toBeNull();
    expect(lists.mock.calls.length).toBeGreaterThan(listed);
    expect(await screen.findByText(/read-again/)).toBeTruthy();
    expectUntouched();
  });
});
