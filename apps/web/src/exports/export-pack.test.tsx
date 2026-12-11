import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { EvidencePackCaptureRequest, EvidencePackCreated } from '@neburyx/contracts';
import type { ApiFailure, ApiResult } from '../api/client.js';
import { ID } from '../lifecycle/harness.js';
import { renderExport, shownState } from './harness.js';

const CREATED: EvidencePackCreated = { packId: 'pack-1', sha256: 'a'.repeat(64), sizeBytes: 1200, createdAtUtc: '2026-12-11T10:15:00.000Z' };
const ok = <T,>(value: T): Promise<ApiResult<T>> => Promise.resolve({ ok: true, value });
const fail = (failure: ApiFailure): Promise<ApiResult<never>> => Promise.resolve({ ok: false, failure });
const server = (code: ApiFailureCode, message: string, details?: object): ApiFailure => ({ code, message, retryable: false, traceId: 't', ...(details === undefined ? {} : { details }) }) as ApiFailure;
type ApiFailureCode = 'INTERNAL_ERROR' | 'RATE_LIMITED' | 'INVALID_REQUEST' | 'AUDIT_UNAVAILABLE' | 'CONFLICT' | 'ACCESS_DENIED' | 'NOT_FOUND' | 'SOURCE_UNAVAILABLE' | 'QUERY_TIMEOUT' | 'SOURCE_BUSY';

const dialog = () => screen.getByRole('dialog', { name: 'Export current view' });
const MAKE = 'Create evidence pack';

async function opened(overrides = {}) {
  const rendered = renderExport(shownState('open'), overrides);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Export' }));
  return { ...rendered, user };
}

async function chosen(overrides = {}) {
  const opening = await opened(overrides);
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
