import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { REVEAL_MARKER_HEADER, type EvidencePackCaptureRequest, type EvidencePackCreated, type EvidencePackStatus, type EvidencePackSummary } from '@neburyx/contracts';
import { createApiClient, type ApiFailure, type ApiResult, type DownloadedFile } from '../api/client.js';
import { ID } from '../lifecycle/harness.js';
import { renderExport, shownState } from './harness.js';

const CREATED: EvidencePackCreated = { packId: 'pack-1', sha256: 'a'.repeat(64), sizeBytes: 1200, createdAtUtc: '2026-12-11T10:15:00.000Z' };
const ok = <T,>(value: T): Promise<ApiResult<T>> => Promise.resolve({ ok: true, value });
const fail = (failure: ApiFailure): Promise<ApiResult<never>> => Promise.resolve({ ok: false, failure });
const server = (code: ApiFailureCode, message: string, details?: object): ApiFailure => ({ code, message, retryable: false, traceId: 't', ...(details === undefined ? {} : { details }) }) as ApiFailure;
type ApiFailureCode = 'INTERNAL_ERROR' | 'RATE_LIMITED' | 'INVALID_REQUEST' | 'AUDIT_UNAVAILABLE' | 'CONFLICT' | 'ACCESS_DENIED' | 'NOT_FOUND' | 'SOURCE_UNAVAILABLE' | 'QUERY_TIMEOUT' | 'SOURCE_BUSY';

const dialog = () => screen.getByRole('dialog', { name: 'Export current view' });
const MAKE = 'Create evidence pack';

const AVAILABLE = () => ok({ available: true as const });

async function opened(overrides = {}, state = shownState('open')) {
  const rendered = renderExport(state, { evidencePackStatus: AVAILABLE, ...overrides });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Export' }));
  return { ...rendered, user };
}

async function chosen(overrides = {}, state = shownState('open')) {
  const opening = await opened(overrides, state);
  await opening.user.click(within(dialog()).getByRole('radio', { name: 'Evidence pack' }));
  return opening;
}

describe('the Evidence pack choice of the Export dialog', () => {
  it('offers JSON, CSV, PNG and Evidence pack as four choices with JSON chosen first', async () => {
    await opened();
    const radios = within(dialog()).getAllByRole('radio');
    expect(radios.map((radio) => radio.parentElement?.textContent)).toEqual(['JSON', 'CSV', 'PNG', 'Evidence pack']);
    expect((within(dialog()).getByRole('radio', { name: 'JSON' }) as HTMLInputElement).checked).toBe(true);
  });

  it('sends the references of the shown view with a key and no value, once, for a double click', async () => {
    const requests: { id: string; body: EvidencePackCaptureRequest; key: string }[] = [];
    let finish: (value: ApiResult<EvidencePackCreated>) => void = () => undefined;
    const createEvidencePack = vi.fn((id: string, body: EvidencePackCaptureRequest, key: string) => (requests.push({ id, body, key }), new Promise<ApiResult<EvidencePackCreated>>((resolve) => (finish = resolve))));
    const { user } = await chosen({ createEvidencePack });
    await user.dblClick(within(dialog()).getByRole('button', { name: MAKE }));
    expect(createEvidencePack).toHaveBeenCalledTimes(1);
    expect(requests[0]).toMatchObject({ id: ID, body: { entities: [{ sourceId: 'demo', entityType: 'type-a', stableId: 'A' }], edges: [], aggregates: [], derived: [] } });
    expect(requests[0]?.body).not.toHaveProperty('mask');
    expect(Object.keys(requests[0]?.body ?? {}).sort()).toEqual(['aggregates', 'derived', 'edges', 'entities']);
    expect(requests[0]?.key).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    await act(async () => finish({ ok: true, value: CREATED }));
  });

  it('turns every control off while the request is out, says what is happening, and ignores Esc', async () => {
    let finish: (value: ApiResult<EvidencePackCreated>) => void = () => undefined;
    const { user } = await chosen({ createEvidencePack: () => new Promise<ApiResult<EvidencePackCreated>>((resolve) => (finish = resolve)) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    const box = within(dialog());
    const busy = box.getByRole('button', { name: 'Creating…' }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect((box.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    expect((box.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(true);
    for (const radio of box.getAllByRole('radio')) expect(radio.matches(':disabled')).toBe(true);
    expect(box.getByText('Creating the evidence pack…')).toBeTruthy();
    expect(box.getByText('Reading the view again, then building and signing the pack. This can take a few seconds. Keep this window open.')).toBeTruthy();
    expect(box.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeNull();
    await act(async () => finish({ ok: true, value: CREATED }));
  });

  it('says the pack was created, offers Close and makes the Format row usable again', async () => {
    const { user } = await chosen({ createEvidencePack: () => ok(CREATED) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    const box = within(dialog());
    await waitFor(() => expect(box.getByText('Evidence pack created.')).toBeTruthy());
    expect(box.getAllByRole('button', { name: 'Close' })).toHaveLength(2);
    expect(box.queryByRole('button', { name: MAKE })).toBeNull();
    for (const radio of box.getAllByRole('radio')) expect(radio.matches(':disabled')).toBe(false);
    await user.click(box.getAllByRole('button', { name: 'Close' }).at(-1) ?? box.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says the pack could not be made when the network fails, keeps the dialog usable and retries with the same key', async () => {
    const keys: string[] = [];
    const createEvidencePack = vi.fn((_id: string, _body: EvidencePackCaptureRequest, key: string) => (keys.push(key), fail({ code: 'NETWORK_UNAVAILABLE' } as ApiFailure)));
    const { user } = await chosen({ createEvidencePack });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    const box = within(dialog());
    expect(box.getByText('The evidence pack could not be made.')).toBeTruthy();
    expect(box.getByText('Try again.')).toBeTruthy();
    await user.click(box.getByRole('button', { name: 'Try again' }));
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    for (const radio of box.getAllByRole('radio')) expect(radio.matches(':disabled')).toBe(false);
  });

  it('says the answer could not be read in the second line for an answer that does not match the contract', async () => {
    const { user } = await chosen({ createEvidencePack: () => fail({ code: 'SCHEMA_MISMATCH' } as ApiFailure) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    expect(within(dialog()).getByText('The evidence pack could not be made.')).toBeTruthy();
    expect(within(dialog()).getByText('The answer could not be read. Try again.')).toBeTruthy();
  });

  it('shows the sentence of the server under the title for an answer of the server', async () => {
    const { user } = await chosen({ createEvidencePack: () => fail(server('RATE_LIMITED', 'Too many requests.')) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    expect(within(dialog()).getByText('The evidence pack could not be made.')).toBeTruthy();
    expect(within(dialog()).getByText('Too many requests.')).toBeTruthy();
  });

  it('sends a new key after the choice or the mask changed, so a retry never repeats a different request', async () => {
    const keys: string[] = [];
    const createEvidencePack = vi.fn((_id: string, _body: EvidencePackCaptureRequest, key: string) => (keys.push(key), fail({ code: 'NETWORK_UNAVAILABLE' } as ApiFailure)));
    const { user } = await chosen({ createEvidencePack });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    await user.click(within(dialog()).getByRole('radio', { name: 'JSON' }));
    await user.click(within(dialog()).getByRole('radio', { name: 'Evidence pack' }));
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    expect(keys[1]).not.toBe(keys[0]);
  });
});

describe('what the dialog says before a pack is made', () => {
  it('heads the preview "Every evidence pack starts with" and lists the six lines', async () => {
    await chosen();
    const box = within(dialog());
    expect(box.getByText('Every evidence pack starts with')).toBeTruthy();
    expect(box.queryByText('Every export starts with')).toBeNull();
    const lines = within(box.getByRole('list')).getAllByRole('listitem').map((item) => item.textContent);
    expect(lines).toEqual(['source: demo', 'captured: when you create it, read again through your access', 'scope: current view (partial)', 'coverage: 1 shown · more not yet retrieved', 'masking: off', 'signature: Ed25519']);
  });

  it('words the mask button, its hint, the footnote and the buttons for a pack', async () => {
    await chosen();
    const box = within(dialog());
    expect(box.getByText('Off · the pack holds all values you may see')).toBeTruthy();
    expect(box.getByText('Hides fields marked pii in neburyx.yaml. Fields your policy masks stay masked. A pack also lists what it could not capture, with the reason.')).toBeTruthy();
    expect(box.getByText('A pack is a signed, point-in-time record. It is not a legal archive.')).toBeTruthy();
    expect(box.queryByText('Exports are partial views, not signed evidence.')).toBeNull();
    expect(box.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(box.getByRole('button', { name: 'Create evidence pack' })).toBeTruthy();
  });

  it('does not say that policy-masked fields stay masked while a reveal is on, as the pack then holds their values', async () => {
    const state = shownState('open');
    state.setMaskRules(new Map([['demo', 'revealable']]));
    state.setMask(false);
    await chosen({}, state);
    expect(within(dialog()).getByText('Hides fields marked pii in neburyx.yaml. A pack also lists what it could not capture, with the reason.')).toBeTruthy();
  });

  it('offers neither the AI summary nor the store option for a pack, and brings the export back when another format is chosen', async () => {
    const { user } = await chosen();
    const box = within(dialog());
    expect(box.queryByText('Include AI case summary')).toBeNull();
    expect(dialog().textContent ?? '').not.toMatch(/configured store/i);
    await user.click(box.getByRole('radio', { name: 'CSV' }));
    expect(box.getByText('Every export starts with')).toBeTruthy();
    expect(box.getByText('Include AI case summary')).toBeTruthy();
    expect(box.getByText('Exports are partial views, not signed evidence.')).toBeTruthy();
    expect(box.getByText('Off · exports include all values')).toBeTruthy();
    expect(box.getByRole('button', { name: 'Download CSV' })).toBeTruthy();
  });

  it('asks for the mask in the request and says so in the masking line when the button is on', async () => {
    const requests: EvidencePackCaptureRequest[] = [];
    const { user } = await chosen({ createEvidencePack: (_id: string, body: EvidencePackCaptureRequest) => (requests.push(body), ok(CREATED)) });
    await user.click(within(dialog()).getByRole('button', { name: 'Mask critical fields' }));
    expect(within(dialog()).getByText(/^masking: on/)).toBeTruthy();
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    expect(requests[0]?.mask).toBe(true);
  });
});

describe('a view too large for a pack', () => {
  const LIMITS = { reason: 'pack-too-large', maxEntities: 1, maxRelationships: 0, maxAggregates: 0, exceeded: 'entities' };
  const tooLarge = (details: object = LIMITS) => server('INVALID_REQUEST', 'This view holds more than one evidence pack can. Hide some items, then capture again.', details);

  it('says the view is too large and sets its counts, exact, against the limits of the answer, with over on the ones over', async () => {
    const { user } = await chosen({ createEvidencePack: () => fail(tooLarge({ ...LIMITS, maxEntities: 300, maxRelationships: 300, maxAggregates: 100 })) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    const box = within(dialog());
    expect(box.getByText('This view is too large for an evidence pack.')).toBeTruthy();
    expect(box.getByText('A pack holds at most 300 entities, 300 relationships and 100 aggregate relationships. Nothing was made. Make the view smaller, then try again.')).toBeTruthy();
    expect(box.getByText('1 · exact · limit 300').closest('div')?.textContent).toBe('Entities1 · exact · limit 300');
  });

  it('marks over every count that is over its limit and none that is not', async () => {
    const { user } = await chosen({ createEvidencePack: () => fail(tooLarge()) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    const rows = within(dialog()).getAllByRole('term').map((term) => term.parentElement?.textContent);
    expect(rows).toEqual(['Entities1 · exact · limit 1', 'Relationships0 · exact · limit 0', 'Aggregate relationships0 · exact · limit 0']);
  });

  it('adds over to the count that is over its limit', async () => {
    const { user } = await chosen({ createEvidencePack: () => fail(tooLarge({ ...LIMITS, maxEntities: 0, exceeded: 'entities' })) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    const rows = within(dialog()).getAllByRole('term').map((term) => term.parentElement?.textContent);
    expect(rows).toEqual(['Entities1 · exact · limit 0 · over', 'Relationships0 · exact · limit 0', 'Aggregate relationships0 · exact · limit 0']);
  });

  it('keeps the dialog usable: another format can be chosen, Cancel closes it and the create button is enabled', async () => {
    const { user } = await chosen({ createEvidencePack: () => fail(tooLarge()) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    const box = within(dialog());
    expect((box.getByRole('button', { name: MAKE }) as HTMLButtonElement).disabled).toBe(false);
    expect((box.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(false);
    await user.click(box.getByRole('radio', { name: 'CSV' }));
    expect(box.getByRole('button', { name: 'Download CSV' })).toBeTruthy();
    await user.click(box.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('refuses an answer with the reason and no numbers as unreadable and invents no figures', async () => {
    const { user } = await chosen({ createEvidencePack: () => fail(tooLarge({ reason: 'pack-too-large' })) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    expect(within(dialog()).getByText('The answer could not be read. Try again.')).toBeTruthy();
    expect(within(dialog()).queryByRole('term')).toBeNull();
  });

  it('sends a new key when the same view is tried again, because a refused request is kept for its key', async () => {
    const keys: string[] = [];
    const { user } = await chosen({ createEvidencePack: (_id: string, _body: EvidencePackCaptureRequest, key: string) => (keys.push(key), fail(tooLarge())) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });
});

describe('a pack that failed', () => {
  const STORE = 'The place where packs are kept is not available, so nothing was kept. Try again, or ask the person who runs this installation.';

  it('says the place where packs are kept is not available for a store failure, naming no path, bucket or error', async () => {
    const { user } = await chosen({ createEvidencePack: () => fail(server('INTERNAL_ERROR', 'ENOENT /var/packs/x: bucket denied')) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    const box = within(dialog());
    expect(box.getByText('The evidence pack could not be made.')).toBeTruthy();
    expect(box.getByText(STORE)).toBeTruthy();
    expect(dialog().textContent ?? '').not.toMatch(/ENOENT|bucket denied|\/var/);
    expect(box.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('says the pack could not be recorded, and that nothing was kept, when the record cannot be written', async () => {
    const { user } = await chosen({ createEvidencePack: () => fail(server('AUDIT_UNAVAILABLE', 'The action could not be recorded, so nothing was returned.')) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    const box = within(dialog());
    expect(box.getByText('The evidence pack was not made because it could not be recorded.')).toBeTruthy();
    expect(box.getByText('Nothing was kept. Try again.')).toBeTruthy();
    expect(box.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it.each([
    ['INTERNAL_ERROR', server('INTERNAL_ERROR', 'm')],
    ['AUDIT_UNAVAILABLE', server('AUDIT_UNAVAILABLE', 'm')],
    ['QUERY_TIMEOUT', server('QUERY_TIMEOUT', 'm')],
    ['SOURCE_BUSY', server('SOURCE_BUSY', 'm')],
  ])('retries after %s with the same key and the same request', async (_name, failure) => {
    const sent: { key: string; body: EvidencePackCaptureRequest }[] = [];
    const { user } = await chosen({ createEvidencePack: (_id: string, body: EvidencePackCaptureRequest, key: string) => (sent.push({ key, body }), fail(failure)) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    await user.click(within(dialog()).getByRole('button', { name: 'Try again' }));
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  it('shows the sentence of the server for a pack id that was taken and sends a new key for the next try', async () => {
    const keys: string[] = [];
    const { user } = await chosen({ createEvidencePack: (_id: string, _body: EvidencePackCaptureRequest, key: string) => (keys.push(key), fail(server('CONFLICT', 'That evidence pack could not be stored. Try again.', { reason: 'pack-id-taken' }))) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    expect(within(dialog()).getByText('That evidence pack could not be stored. Try again.')).toBeTruthy();
    await user.click(within(dialog()).getByRole('button', { name: 'Try again' }));
    expect(keys[1]).not.toBe(keys[0]);
  });

  it.each([
    ['ACCESS_DENIED', 'You do not have access.'],
    ['NOT_FOUND', 'Not found.'],
    ['RATE_LIMITED', 'Too many requests.'],
    ['SOURCE_UNAVAILABLE', 'The source is unavailable.'],
  ] as const)('shows only the sentence of the server for %s, and no sentence of its own', async (code, message) => {
    const { user } = await chosen({ createEvidencePack: () => fail(server(code, message)) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    const notice = within(dialog()).getByRole('status');
    expect(notice.textContent).toBe(`The evidence pack could not be made.${message}`);
  });

  it.each([
    ['the store', server('INTERNAL_ERROR', 'm')],
    ['the record', server('AUDIT_UNAVAILABLE', 'm')],
    ['a refusal', server('ACCESS_DENIED', 'm')],
  ])('turns the format row, Cancel and the close control back on after a failure of %s', async (_name, failure) => {
    const { user } = await chosen({ createEvidencePack: () => fail(failure) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    const box = within(dialog());
    for (const radio of box.getAllByRole('radio')) expect(radio.matches(':disabled')).toBe(false);
    expect((box.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(false);
    expect((box.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('a source that changed while the pack was made', () => {
  const CHANGED = 'The source or its policy changed while this pack was being made, so no pack was kept. Make the pack again.';
  const changed = () => server('CONFLICT', CHANGED, { reason: 'pack-binding-changed' });

  it('shows the sentence of the server under the title, keeps the dialog usable and offers Try again', async () => {
    const { user } = await chosen({ createEvidencePack: () => fail(changed()) });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    const box = within(dialog());
    expect(box.getByRole('status').textContent).toBe(`The evidence pack could not be made.${CHANGED}`);
    expect(box.getByRole('button', { name: 'Try again' })).toBeTruthy();
    for (const radio of box.getAllByRole('radio')) expect(radio.matches(':disabled')).toBe(false);
  });

  it('never sends the same key again after this answer, and shows the created state alone when the next try is made', async () => {
    const keys: string[] = [];
    let answered = 0;
    const createEvidencePack = vi.fn((_id: string, _body: EvidencePackCaptureRequest, key: string) => (keys.push(key), (answered += 1) === 1 ? fail(changed()) : ok(CREATED)));
    const { user } = await chosen({ createEvidencePack });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    await user.click(within(dialog()).getByRole('button', { name: 'Try again' }));
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
    const box = within(dialog());
    await waitFor(() => expect(box.getByText('Evidence pack created.')).toBeTruthy());
    expect(box.queryByText(CHANGED)).toBeNull();
    expect(box.queryByText('The evidence pack could not be made.')).toBeNull();
  });
});

const status = (value: EvidencePackStatus) => () => ok(value);
const radio = () => within(dialog()).getByRole('radio', { name: 'Evidence pack' }) as HTMLInputElement;

describe('the Evidence pack choice when packs are not available', () => {
  const SENTENCES = {
    'key-not-configured': 'Evidence packs are not available: no signing key is set up.',
    'not-in-this-edition': 'Evidence packs are not part of this build of Neburyx.',
    'store-not-configured': 'No place to keep packs is set up, so packs cannot be kept.',
    'not-configured': 'No signing key and no place to keep packs are set up, so packs cannot be made.',
  } as const;

  for (const [reason, sentence] of Object.entries(SENTENCES)) {
    it(`locks the choice with its reason for ${reason}, and the rest works as an export's`, async () => {
      await opened({ evidencePackStatus: status({ available: false, reason: reason as keyof typeof SENTENCES }) });
      await waitFor(() => expect(within(dialog()).getByText(sentence)).toBeTruthy());
      expect(radio().disabled).toBe(true);
      expect(radio().getAttribute('aria-describedby')).toBe(within(dialog()).getByText(sentence).id);
      expect(dialog().querySelector('.export-format-pack .icon-lock')).not.toBeNull();
      expect((within(dialog()).getByRole('radio', { name: 'CSV' }) as HTMLInputElement).disabled).toBe(false);
      expect(within(dialog()).getByRole('button', { name: 'Download JSON' })).toBeTruthy();
    });
  }

  it('keeps the choice off, with no reason, while the status is out, and the other formats work at once', async () => {
    const { user } = await opened({ evidencePackStatus: () => new Promise(() => undefined) });
    expect(radio().disabled).toBe(true);
    expect(dialog().querySelector('.export-pack-unavailable')).toBeNull();
    await user.click(within(dialog()).getByRole('radio', { name: 'CSV' }));
    expect((within(dialog()).getByRole('radio', { name: 'CSV' }) as HTMLInputElement).checked).toBe(true);
  });

  it('keeps the choice off, with no reason, when the status cannot be read', async () => {
    const read = vi.fn(() => fail(server('INTERNAL_ERROR', 'no')));
    await opened({ evidencePackStatus: read });
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(radio().disabled).toBe(true);
    expect(dialog().querySelector('.export-pack-unavailable')).toBeNull();
  });

  it('turns the choice on whatever the edition, once the status says packs are available', async () => {
    await opened();
    await waitFor(() => expect(radio().disabled).toBe(false));
    expect(dialog().querySelector('.export-format-pack .icon-lock')).toBeNull();
  });

  it('takes the locked state for the reason of a late refusal, goes back to JSON and sends no file', async () => {
    const downloadExport = vi.fn();
    const createExport = vi.fn();
    const { user } = await chosen({ createEvidencePack: () => fail({ code: 'EVIDENCE_UNAVAILABLE', message: 'x', retryable: false, traceId: 't', details: { reason: 'store-not-configured' } } as unknown as ApiFailure), downloadExport, createExport });
    await user.click(within(dialog()).getByRole('button', { name: MAKE }));
    await waitFor(() => expect(within(dialog()).getByText(SENTENCES['store-not-configured'])).toBeTruthy());
    expect(radio().disabled).toBe(true);
    expect((within(dialog()).getByRole('radio', { name: 'JSON' }) as HTMLInputElement).checked).toBe(true);
    expect(downloadExport).not.toHaveBeenCalled();
    expect(createExport).not.toHaveBeenCalled();
  });
});

const summary = (over: { entities?: number; relationships?: number; absent?: unknown[] } = {}): EvidencePackSummary =>
  ({ status: 'stored', packId: 'pack-1', investigationId: ID, sourceId: 'demo', createdAtUtc: CREATED.createdAtUtc, sizeBytes: 1200, sha256: 'a'.repeat(64), detail: { captured: { entities: over.entities ?? 10, relationships: over.relationships ?? 13, aggregateRelationships: 0, evidenceRecords: 0, queries: { value: 1, quality: 'exact', scope: 's' }, maskedFields: 0, viewImage: 'absent' }, evidenceValuesNotShown: [], serverVersion: '5', absent: over.absent ?? [] }, manifest: {} }) as unknown as EvidencePackSummary;
const exact = (value: number) => ({ value, quality: 'exact' as const, scope: 's' });

async function made(overrides = {}) {
  const opening = await chosen({ createEvidencePack: () => ok(CREATED), ...overrides });
  await opening.user.click(within(dialog()).getByRole('button', { name: MAKE }));
  await waitFor(() => expect(within(dialog()).getByText('Evidence pack created.')).toBeTruthy());
  return opening;
}

describe('the created state of the Evidence pack choice', () => {
  it('reads the stored pack and says what it holds and what is absent', async () => {
    const evidencePackSummary = vi.fn(() => ok(summary({ absent: [{ kind: 'not-retrieved', count: exact(3) }, { kind: 'evidence-unavailable', count: exact(1) }] })));
    await made({ evidencePackSummary });
    await waitFor(() => expect(within(dialog()).getByText('It holds 10 entities and 13 relationships, both exact. 4 items are absent, each with its reason.')).toBeTruthy());
    expect(evidencePackSummary).toHaveBeenCalledWith('pack-1', undefined, 'demo');
  });

  it('says nothing is absent for a pack that holds the whole view', async () => {
    await made({ evidencePackSummary: () => ok(summary()) });
    await waitFor(() => expect(within(dialog()).getByText('It holds 10 entities and 13 relationships, both exact. Nothing is absent. Every element the view held was captured.')).toBeTruthy());
  });

  it('counts a single entity and a single absent item in the singular', async () => {
    await made({ evidencePackSummary: () => ok(summary({ entities: 1, relationships: 1, absent: [{ kind: 'x', count: exact(1) }] })) });
    await waitFor(() => expect(within(dialog()).getByText('It holds 1 entity and 1 relationship, both exact. 1 item is absent, with its reason.')).toBeTruthy());
  });

  it('gives a total that is not exact its count words, and no number when a count has none', async () => {
    const cases: readonly [unknown[], string][] = [
      [[{ kind: 'not-retrieved', count: { value: 38, quality: 'estimated', scope: 's' } }, { kind: 'x', count: exact(2) }], '~ 40 (estimated) items are absent, each with its reason.'],
      [[{ kind: 'not-retrieved', count: { value: 120, quality: 'lowerBound', scope: 's' } }], '≥ 120 · lower bound items are absent, each with its reason.'],
      [[{ kind: 'not-retrieved', count: { quality: 'unknown', scope: 's' } }], 'What the pack does not hold, each with its reason.'],
    ];
    for (const [absent, sentence] of cases) {
      const run = await made({ evidencePackSummary: () => ok(summary({ absent })) });
      await waitFor(() => expect(within(dialog()).getByText(`It holds 10 entities and 13 relationships, both exact. ${sentence}`)).toBeTruthy());
      await run.user.click(within(dialog()).getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement);
      cleanup();
    }
  });

  it('keeps the headline and the links, and leaves the figures out, when the summary cannot be read', async () => {
    const evidencePackSummary = vi.fn(() => fail(server('INTERNAL_ERROR', 'no')));
    await made({ evidencePackSummary });
    await waitFor(() => expect(evidencePackSummary).toHaveBeenCalled());
    const box = within(dialog());
    expect(box.getByText('Evidence pack created.')).toBeTruthy();
    expect(box.getByRole('link', { name: 'Open in Evidence packs' })).toBeTruthy();
    expect(box.getByRole('button', { name: 'Download pack' })).toBeTruthy();
    expect(box.queryByText(/It holds/)).toBeNull();
  });

  it('opens the Evidence packs tab from the link and closes the dialog', async () => {
    const { user } = await made({ evidencePackSummary: () => ok(summary()) });
    const link = within(dialog()).getByRole('link', { name: 'Open in Evidence packs' });
    expect(link.getAttribute('href')).toBe('/investigations?tab=evidence');
    await user.click(link);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes with Close and with Esc, and the focus goes back to Export', async () => {
    const { user } = await made({ evidencePackSummary: () => ok(summary()) });
    await user.click(within(dialog()).getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Export' })));
    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

const FILE: DownloadedFile = { blob: new Blob(['zip']), filename: 'evidence-pack-pack-1.zip' };
const download = (name = 'Download pack') => within(dialog()).getByRole('button', { name }) as HTMLButtonElement;

describe('downloading the created pack from the dialog', () => {
  it('asks for the pack of a revealed source with the reveal, for its summary and for its file', async () => {
    const sent: string[] = [];
    const client = createApiClient(
      (input, init) => {
        sent.push(`${input} ${init?.headers?.[REVEAL_MARKER_HEADER] ?? 'not revealed'}`);
        return Promise.resolve(new Response('{}', { status: 404 }));
      },
      { reveal: (source) => ('sourceId' in source && source.sourceId === 'demo' ? 'turn-1' : undefined) },
    );
    const { user } = await made({ evidencePackSummary: client.evidencePackSummary, downloadEvidencePack: client.downloadEvidencePack });
    await user.click(download());
    await waitFor(() => expect(sent).toEqual(['/v1/evidence-packs/pack-1?mask=false turn-1', '/v1/evidence-packs/pack-1/download?mask=false turn-1']));
  });

  it('hands the file to the browser and leaves the pack created', async () => {
    const downloadEvidencePack = vi.fn(() => ok(FILE));
    const { user } = await made({ downloadEvidencePack, evidencePackSummary: () => ok(summary()) });
    await user.click(download());
    await waitFor(() => expect(downloadEvidencePack).toHaveBeenCalledWith('pack-1', expect.any(AbortSignal), 'demo'));
    await waitFor(() => expect(download().disabled).toBe(false));
    expect(within(dialog()).getByText('Evidence pack created.')).toBeTruthy();
  });

  it('shows the title alone for a refusal, as the frame does, and lets the download be tried again', async () => {
    const downloadEvidencePack = vi.fn(() => fail(server('ACCESS_DENIED', 'Your access to this investigation changed.', { reason: 'pack-access-changed' })));
    const { user } = await made({ downloadEvidencePack, evidencePackSummary: () => ok(summary()) });
    await user.click(download());
    await waitFor(() => expect(within(dialog()).getByText('The pack could not be downloaded.')).toBeTruthy());
    expect(within(dialog()).queryByText('Your access to this investigation changed.')).toBeNull();
    expect(download().disabled).toBe(false);
  });

  it('says the stored file is damaged and offers no second try', async () => {
    const damaged = { code: 'EVIDENCE_PACK_DAMAGED', message: 'x', retryable: false, traceId: 't' } as unknown as ApiFailure;
    const { user } = await made({ downloadEvidencePack: () => fail(damaged), evidencePackSummary: () => ok(summary()) });
    await user.click(download());
    await waitFor(() => expect(within(dialog()).getByText('This pack cannot be downloaded.')).toBeTruthy());
    expect(within(dialog()).getByText(/no longer matches the hash recorded when the pack was made/)).toBeTruthy();
    expect(download().disabled).toBe(true);
  });

  it('shows the same title alone for any other failure', async () => {
    const { user } = await made({ downloadEvidencePack: () => fail({ code: 'NETWORK_UNAVAILABLE' } as unknown as ApiFailure), evidencePackSummary: () => ok(summary()) });
    await user.click(download());
    await waitFor(() => expect(within(dialog()).getByText('The pack could not be downloaded.')).toBeTruthy());
    expect(download().disabled).toBe(false);
    expect(within(dialog()).queryByText('Try again.')).toBeNull();
    expect(within(dialog()).queryByText('The export could not be made. Try again.')).toBeNull();
  });

  it('reads Preparing… while it is out and a second press sends nothing', async () => {
    let finish: (value: ApiResult<DownloadedFile>) => void = () => undefined;
    const downloadEvidencePack = vi.fn(() => new Promise<ApiResult<DownloadedFile>>((resolve) => (finish = resolve)));
    const { user } = await made({ downloadEvidencePack, evidencePackSummary: () => ok(summary()) });
    await user.click(download());
    expect(download('Preparing…').getAttribute('aria-disabled')).toBe('true');
    await user.dblClick(download('Preparing…'));
    expect(downloadEvidencePack).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ok: true, value: FILE }));
  });
});

describe('cancelling the download of the created pack', () => {
  const held = async () => {
    let signal: AbortSignal | undefined;
    let finish: (value: ApiResult<DownloadedFile>) => void = () => undefined;
    const downloadEvidencePack = vi.fn((_id: string, given?: AbortSignal) => ((signal = given), new Promise<ApiResult<DownloadedFile>>((resolve) => (finish = resolve))));
    const opening = await made({ downloadEvidencePack, evidencePackSummary: () => ok(summary()) });
    await opening.user.click(download());
    return { ...opening, signal: () => signal, finish: (value: ApiResult<DownloadedFile>) => act(async () => finish(value)) };
  };

  it('shows Cancel beside Preparing… and, when chosen, aborts with no sentence and the download usable', async () => {
    const run = await held();
    await run.user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(run.signal()?.aborted).toBe(true);
    expect(within(dialog()).queryByText('The pack could not be downloaded.')).toBeNull();
    expect(download().disabled).toBe(false);
    await run.finish({ ok: true, value: FILE });
    expect(within(dialog()).getByText('Evidence pack created.')).toBeTruthy();
  });

  it('aborts and closes with Esc', async () => {
    const run = await held();
    await run.user.keyboard('{Escape}');
    expect(run.signal()?.aborted).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    await run.finish({ ok: true, value: FILE });
  });

  it('aborts and closes with Close', async () => {
    const run = await held();
    await run.user.click(within(dialog()).getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement);
    expect(run.signal()?.aborted).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('ignores an answer that comes after the cancel', async () => {
    const run = await held();
    await run.user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    await run.finish({ ok: false, failure: server('INTERNAL_ERROR', 'late') });
    expect(within(dialog()).queryByText('late')).toBeNull();
    expect(download().disabled).toBe(false);
  });
});

describe('the signature line of the preview', () => {
  const KEY_ID = '3f9c2a'.padEnd(64, '1');

  it('names the first 6 characters of the key id the status gives', async () => {
    await chosen({ evidencePackStatus: () => ok({ available: true, keyId: KEY_ID }) });
    await waitFor(() => expect(within(dialog()).getByText('signature: Ed25519 · key 3f9c2a')).toBeTruthy());
  });

  it('reads signature: Ed25519 alone when the status names no key', async () => {
    await chosen();
    expect(within(dialog()).getByText('signature: Ed25519')).toBeTruthy();
  });
});

describe('the Evidence pack choice once the policy holds masking on', () => {
  it('says it is locked by the policy as the file choices do, and asks for a masked pack', async () => {
    const state = shownState('open');
    state.lockMask('demo');
    const requests: EvidencePackCaptureRequest[] = [];
    const { user } = await chosen({ createEvidencePack: (_id: string, body: EvidencePackCaptureRequest) => (requests.push(body), ok(CREATED)) }, state);
    const box = within(dialog());
    const toggle = box.getByRole('button', { name: 'Mask critical fields' });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle).toHaveProperty('disabled', true);
    expect(box.getByText(/^On · Locked by policy/)).toBeTruthy();
    expect(box.getByText('Your organization’s policy masks these fields in every export. You cannot turn this off.')).toBeTruthy();
    await user.click(box.getByRole('button', { name: MAKE }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toMatchObject({ mask: true });
  });
});
