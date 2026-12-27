import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createPanelRegistry, usePanels } from '../workspace/panel-registry.js';
import { PanelsProvider } from '../workspace/panel-registry.js';
import { found, REGISTRY } from './lookup-fixtures.js';
import { bindLookupPanel } from './lookup-binder.js';
import type { LookupResult, PanelOutcome, PanelState } from './lookup-flow.js';
import { panelOf, resultOf } from './lookup-test-rig.js';
import { LookupPanel } from './lookup-panel.js';
import { createLookupStore } from './lookup-store.js';
import { LOOKUP_MAX_STRING_CHARACTERS, type LookupSendResponse } from '@neburyx/contracts';

const answer = (over: Partial<LookupSendResponse> = {}): LookupSendResponse => ({ ...found(), ...over }) as LookupSendResponse;
const state = (outcome: PanelOutcome): PanelState =>
  panelOf({ subject: 'Jordan Lee (synthetic)', destination: { id: REGISTRY.id, label: REGISTRY.label, host: REGISTRY.host }, confirmedAt: '2026-12-05T22:21:30.000Z', parameterNames: ['name', 'country'], outcome });
const propsOf = (panel: PanelState) => ({ result: resultOf(panel), returnTo: panel.returnTo });
const joined = (row: { label: string; value: string }): string => (row.label === '' ? row.value : row.value === '' ? `${row.label}:` : `${row.label}: ${row.value}`);
const item = (number: number, of: number, rows: { indent: number; label: string; value: string }[], truncated: string[] = []) => ({ number, of, origin: 'external' as const, provenance: { provider: 'x', retrievedAt: '2026-12-05T22:21:00.000Z' }, lines: rows.map((row) => ({ indent: row.indent, text: joined(row) })), rows, truncated });
const show = (panel: PanelState, onClose = vi.fn()) => {
  render(<LookupPanel {...propsOf(panel)} onClose={onClose} />);
  return onClose;
};
const text = () => document.body.textContent ?? '';

describe('a found answer', () => {
  const three = answer({
    retrievedAt: '2026-12-05T22:21:00.000Z',
    sizeBytes: 1025,
    items: [
      item(1, 3, [{ indent: 0, label: 'Registered business', value: 'Lee Holdings Ltd' }, { indent: 0, label: 'Status', value: 'Active since 2019' }, { indent: 0, label: 'Registry: status', value: 'open' }]),
      item(2, 3, [{ indent: 0, label: 'Officers', value: '' }, { indent: 1, label: '', value: 'Alex Example · director' }, { indent: 1, label: '2026', value: 'filed' }, { indent: 2, label: 'when', value: 'now: later' }]),
      item(3, 3, [{ indent: 0, label: 'Notes', value: 'x'.repeat(30) }], ['Notes']),
    ],
  });

  it('shows markup, a link and a script as text: no element, no link, no image, nothing fetched', () => {
    const fetching = vi.spyOn(globalThis, 'fetch');
    const hostile = answer({ items: [item(1, 1, [{ indent: 0, label: 'note', value: '<a href="https://evil.test">x</a> <script>run()</script> <img src="https://evil.test/p.png"> [t](https://evil.test)' }])] });
    show(state({ kind: 'answer', answer: hostile }));
    expect(text()).toContain('<a href="https://evil.test">x</a> <script>run()</script> <img src="https://evil.test/p.png"> [t](https://evil.test)');
    expect(document.querySelector('a, script, img, iframe')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(fetching).not.toHaveBeenCalled();
    fetching.mockRestore();
  });

  it('shows the subject, the banner, where it came from, what was sent, the label, the note, the footer and Close', () => {
    show(state({ kind: 'answer', answer: three }));
    expect(screen.getByRole('heading', { name: 'Outside lookup' })).toBeTruthy();
    expect(text()).toContain('Jordan Lee (synthetic)');
    expect(text()).toContain('Untrusted');
    expect(text()).toContain('Not source evidence. Not added to the graph. Not read by the Assistant or by Look for me.');
    expect(text()).toContain('lookup.example.test');
    expect(text()).toContain('22:21 UTC · 1,025 bytes');
    expect(text()).toContain('name, country · confirmed 22:21 UTC');
    expect(text()).toContain('Returned text, shown as plain text · 3 items');
    expect(text()).toContain('Links and instructions in this text are not followed.');
    expect(text()).toContain('This result is not saved. Closing discards it.');
    expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(2);
  });

  it('gives each item its own heading, its own marker, label and value rows, indented nested values and a cut marker for a cut string', () => {
    show(state({ kind: 'answer', answer: three }));
    const second = screen.getByRole('region', { name: 'Item 2 of 3' });
    expect(within(second).getByText('Outside material')).toBeTruthy();
    expect(within(second).getByText('Officers')).toBeTruthy();
    expect(within(second).getByText('2026: filed')).toBeTruthy();
    expect(within(second).getByText('when: now: later').getAttribute('style')).toContain('--lookup-indent: 1');
    expect(within(second).getByText('Alex Example · director').getAttribute('style')).toContain('--lookup-indent: 0');
    expect(within(screen.getByRole('region', { name: 'Item 1 of 3' })).getByText('Lee Holdings Ltd')).toBeTruthy();
    // a key that holds the separator stays whole, as the host sent it
    expect(within(screen.getByRole('region', { name: 'Item 1 of 3' })).getByText('Registry: status')).toBeTruthy();
    const third = screen.getByRole('region', { name: 'Item 3 of 3' });
    expect(third.textContent).toContain('Truncated');
    expect(third.textContent).toContain(`cut at ${LOOKUP_MAX_STRING_CHARACTERS.toLocaleString('en-US')} characters`);
    expect(screen.getByRole('region', { name: 'Item 1 of 3' }).textContent).not.toContain('Truncated');
  });

  it('shows the size as the exact number of bytes with thousands separators, and one byte in the singular', () => {
    for (const [bytes, shown] of [[0, '0 bytes'], [1, '1 byte'], [312, '312 bytes'], [1180, '1,180 bytes']] as const) {
      const { unmount } = render(<LookupPanel {...propsOf(state({ kind: 'answer', answer: answer({ sizeBytes: bytes, retrievedAt: '2026-12-05T22:21:00.000Z' }) }))} onClose={() => undefined} />);
      expect(text()).toContain(`22:21 UTC · ${shown}`);
      unmount();
    }
  });
});

describe('an answer that holds no text', () => {
  const none = (over: Partial<LookupSendResponse>, kind: PanelOutcome = { kind: 'answer', answer: answer() }) => state(kind.kind === 'answer' ? { kind: 'answer', answer: { ...(({ items: _items, ...rest }) => rest)(answer()), ...over } as LookupSendResponse } : kind);

  it('O1: not found says so with the host, and the size is in exact bytes', () => {
    show(none({ outcome: 'not-found', sizeBytes: 312, retrievedAt: '2026-12-05T22:21:00.000Z' }));
    expect(text()).toContain('Nothing found');
    expect(text()).toContain('lookup.example.test had no match for the fields sent. This does not mean the subject is clear.');
    expect(text()).toContain('22:21 UTC · 312 bytes');
    expect(text()).toContain('This result is not saved. Closing discards it.');
    expect(text()).not.toContain('Untrusted');
  });

  it.each([undefined, 'invalid-answer' as const])('O2: unavailable (sub-code %s) says the same and shows no code', (code) => {
    show(none({ outcome: 'unavailable', code: code ?? 'connect-failed', sizeBytes: 0 }));
    expect(text()).toContain('Could not get an answer');
    expect(text()).toContain('The lookup could not be completed. Nothing was returned.');
    expect(text()).toContain('Confirmedname, country · 22:21 UTC');
    expect(text()).not.toMatch(/connect-failed|invalid-answer|bytes/);
  });

  it.each([[10_000, '10 seconds'], [1000, '1 second'], [2500, '2,500 milliseconds'], [10_001, '10,001 milliseconds']] as const)('O3: timed out names the configured %i ms as %s', (ms, shown) => {
    show(none({ outcome: 'timed-out', timeoutSeconds: 10, timeoutMs: ms, sizeBytes: 0 }));
    expect(text()).toContain(`The lookup did not complete within ${shown}. Nothing was returned.`);
    expect(text()).not.toMatch(/bytes/);
  });

  it('O4: cancelled after the server confirmed dispatch says the request had gone, with the Sent row', () => {
    show(none({ outcome: 'cancelled', dispatched: 'yes', sizeBytes: 0 }));
    expect(text()).toContain('Lookup cancelled');
    expect(text()).toContain('You cancelled it. The request had already been sent; nothing was returned.');
    expect(text()).toContain('Sentname, country · confirmed 22:21 UTC');
  });

  it('O10: cancelled before the request was dispatched says nothing was sent, with the Confirmed row', () => {
    show(none({ outcome: 'cancelled', dispatched: 'no', sizeBytes: 0 }));
    expect(text()).toContain('Cancelled before it was sent. Nothing was sent.');
    expect(text()).toContain('You pressed Cancel before the request left. Prepare it again to try another lookup.');
    expect(text()).toContain('Confirmedname, country · 22:21 UTC');
    expect(text()).not.toMatch(/already been sent|Lookup cancelled|Sent(?!ing)/);
  });

  it('O9 also for a cancel the server reports with the dispatch unknown, and a timeout or an oversized answer with it unknown has the Confirmed row', () => {
    show(none({ outcome: 'cancelled', dispatched: 'unknown', sizeBytes: 0 }));
    expect(text()).toContain('Cancelled. The lookup may already have been sent.');
    expect(text()).toContain('Confirmedname, country · 22:21 UTC');
    cleanup();
    show(none({ outcome: 'timed-out', timeoutSeconds: 10, timeoutMs: 10_000, dispatched: 'unknown', sizeBytes: 0 }));
    expect(text()).toContain('Confirmedname, country · 22:21 UTC');
    cleanup();
    show(none({ outcome: 'timed-out', timeoutSeconds: 10, timeoutMs: 10_000, dispatched: 'yes', sizeBytes: 0 }));
    expect(text()).toContain('Sentname, country · confirmed 22:21 UTC');
  });

  it('O9: cancelled with no answer from the server says it may have been sent and keeps the Confirmed row', () => {
    show(none({}, { kind: 'cancelled-unknown' }));
    expect(text()).toContain('Cancelled. The lookup may already have been sent.');
    expect(text()).toContain('If it was sent, any answer is discarded and nothing is saved.');
    expect(text()).toContain('Confirmedname, country · 22:21 UTC');
    expect(text()).not.toMatch(/already been sent;|Lookup cancelled/);
  });

  it.each([[16_384, '16,384 bytes'], [16_385, '16,385 bytes'], [40_960, '40,960 bytes']] as const)('O5: too large names the configured %i bytes as exact bytes', (bytes, shown) => {
    show(none({ outcome: 'too-large', maxResultKiB: 99, maxResultBytes: bytes, sizeBytes: 0 }));
    expect(text()).toContain(`The answer was larger than the ${shown} allowed, so reading stopped there. None of it is shown.`);
    expect(text()).not.toMatch(/KiB|KB/);
  });

  describe('the second row of every outcome: Sent only when the request was written out, Confirmed otherwise', () => {
    const base = { sizeBytes: 0 };
    const cases: ReadonlyArray<[string, Partial<LookupSendResponse>, 'Sent' | 'Confirmed']> = [
      ['found', { outcome: 'found', dispatched: 'yes' }, 'Sent'],
      ['not-found', { outcome: 'not-found', dispatched: 'yes' }, 'Sent'],
      ['unavailable', { outcome: 'unavailable', code: 'connect-failed', dispatched: 'no' }, 'Confirmed'],
      ['timed-out, written out', { outcome: 'timed-out', timeoutSeconds: 10, timeoutMs: 10_000, dispatched: 'yes' }, 'Sent'],
      ['timed-out, write unconfirmed', { outcome: 'timed-out', timeoutSeconds: 10, timeoutMs: 10_000, dispatched: 'unknown' }, 'Confirmed'],
      ['too-large, written out', { outcome: 'too-large', maxResultKiB: 16, maxResultBytes: 16_384, dispatched: 'yes' }, 'Sent'],
      ['too-large, write unconfirmed', { outcome: 'too-large', maxResultKiB: 16, maxResultBytes: 16_384, dispatched: 'unknown' }, 'Confirmed'],
      ['cancelled, never connected', { outcome: 'cancelled', dispatched: 'no' }, 'Confirmed'],
      ['cancelled, write unconfirmed', { outcome: 'cancelled', dispatched: 'unknown' }, 'Confirmed'],
      ['cancelled, written out', { outcome: 'cancelled', dispatched: 'yes' }, 'Sent'],
    ];
    it.each(cases)('%s: %s', (_name, over, row) => {
      show(none({ ...base, ...over }));
      const labels = [...document.querySelectorAll('dt')].map((term) => term.textContent);
      expect(labels).toContain(row);
      expect(labels).not.toContain(row === 'Sent' ? 'Confirmed' : 'Sent');
    });

    it.each([
      ['a failure of unknown kind', { kind: 'no-answer' }, 'Confirmed'],
      ['a cancel with no word from the server', { kind: 'cancelled-unknown' }, 'Confirmed'],
      ['an unconfirmed record (the request was written out)', { kind: 'unconfirmed' }, 'Sent'],
      ['a result withheld because the person’s access changed', { kind: 'withheld', dispatched: 'yes' }, 'Sent'],
    ] as const)('%s', (_name, outcome, row) => {
      show(none({}, outcome));
      const labels = [...document.querySelectorAll('dt')].map((term) => term.textContent);
      expect(labels).toContain(row);
      expect(labels).not.toContain(row === 'Sent' ? 'Confirmed' : 'Sent');
    });
  });

  it('says of a withheld result that the lookup was sent and why nothing is shown, with no unconfirmed chip', () => {
    show(none({}, { kind: 'withheld', dispatched: 'yes' }));
    expect(text()).toContain('Sent, but the result can’t be shown');
    expect(text()).toContain('The lookup was sent. Its result is not shown because your access changed while it ran.');
    expect(screen.queryByText('Unconfirmed')).toBeNull();
  });

  it('O6: unconfirmed shows the chip, the time as unconfirmed and no result, and offers nothing but Close', () => {
    show(none({}, { kind: 'unconfirmed' }));
    expect(text()).toContain('22:21 UTC · unconfirmed');
    expect(screen.getAllByText('Unconfirmed').length).toBeGreaterThan(0);
    expect(text()).toContain('Sent, but the result can’t be shown');
    expect(text()).toContain('The lookup was sent. Its result is not shown because the audit log could not record it.');
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Close', 'Close']);
  });

  it('O8: a failure the flow could not classify says the lookup did not complete, claims nothing of the destination, and has Confirmed in place of Sent', () => {
    show(none({}, { kind: 'no-answer' }));
    expect(text()).toContain('The lookup did not complete. Nothing was returned.');
    expect(text()).toContain('The request failed before an answer came back. Try again, or tell your administrator if it keeps happening.');
    expect(text()).toContain('Confirmedname, country · 22:21 UTC');
    expect(text()).not.toMatch(/unavailable|Sent|bytes/);
  });
});

describe('the panel of the registry', () => {
  function Panels() {
    return (
      <>
        {usePanels().map((panel) => (
          <panel.content key={panel.registration} />
        ))}
      </>
    );
  }

  it('is registered while the store holds an answer, and closing it takes it out and leaves nothing held', async () => {
    const panels = createPanelRegistry();
    const store = createLookupStore();
    const stop = bindLookupPanel(panels, store);
    render(
      <PanelsProvider registry={panels}>
        <Panels />
      </PanelsProvider>,
    );
    expect(panels.view.getState()).toHaveLength(0);
    act(() => store.showPanel(state({ kind: 'answer', answer: answer() })));
    expect(panels.view.getState().map((panel) => panel.id)).toEqual(['outside-lookup']);
    await userEvent.setup().keyboard('{Escape}');
    expect(store.panel.getState()).toBeUndefined();
    expect(panels.view.getState()).toHaveLength(0);
    stop();
  });

  it('takes the panel out when the binding stops', () => {
    const panels = createPanelRegistry();
    const store = createLookupStore();
    const stop = bindLookupPanel(panels, store);
    store.showPanel(state({ kind: 'cancelled-unknown' }));
    expect(panels.view.getState()).toHaveLength(1);
    stop();
    expect(panels.view.getState()).toHaveLength(0);
  });
});

describe('the inspector under the panel', () => {
  it('is out of reach of Tab while the panel is open, and back when it closes', () => {
    const inspector = document.createElement('div');
    inspector.setAttribute('data-panel', 'inspector');
    document.body.append(inspector);
    const { unmount } = render(<LookupPanel {...propsOf(state({ kind: 'cancelled-unknown' }))} onClose={() => undefined} />);
    expect(inspector.hasAttribute('inert')).toBe(true);
    unmount();
    expect(inspector.hasAttribute('inert')).toBe(false);
    inspector.remove();
  });

  it('puts the resize handle and the collapse toggle of the inspector out of reach too, as they sit beside its panel in one frame', () => {
    const frame = document.createElement('div');
    frame.className = 'panel-frame';
    frame.innerHTML = '<div class="panel" data-panel="inspector"><button>inside</button></div><div role="separator" tabindex="0" id="handle"></div><button id="toggle">collapse</button>';
    document.body.append(frame);
    const { unmount } = render(<LookupPanel {...propsOf(state({ kind: 'cancelled-unknown' }))} onClose={() => undefined} />);
    for (const id of ['handle', 'toggle']) expect(frame.querySelector(`#${id}`)?.closest('[inert]')).toBe(frame);
    unmount();
    expect(frame.hasAttribute('inert')).toBe(false);
    frame.remove();
  });

  it('closes on Escape from the frame\'s own resize handle, once, whatever else listens', () => {
    const frame = document.createElement('div');
    frame.className = 'panel-frame';
    const host = document.createElement('div');
    const handle = document.createElement('div');
    handle.setAttribute('tabindex', '0');
    frame.append(host, handle);
    document.body.append(frame);
    const onClose = vi.fn();
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    const { unmount } = render(<LookupPanel {...propsOf(state({ kind: 'cancelled-unknown' }))} onClose={onClose} />, { container: host });
    fireEvent.keyDown(handle, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    document.removeEventListener('keydown', outer);
    unmount();
    frame.remove();
  });

  it('gives the focus back to the control that opened the lookup when the panel goes, and announces an outcome that holds no text', async () => {
    const trigger = document.createElement('button');
    document.body.append(trigger);
    const { unmount } = render(<LookupPanel {...propsOf({ ...state({ kind: 'cancelled-unknown' }), returnTo: trigger })} onClose={() => undefined} />);
    expect(screen.getByRole('region', { name: 'Outside lookup' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Cancelled. The lookup may already have been sent.');
    unmount();
    await Promise.resolve();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });
});

describe('a result withheld because the person’s access changed', () => {
  const withheld = (dispatched: 'no' | 'unknown' | 'yes'): PanelState => {
    const { subject: _left, ...without } = resultOf(state({ kind: 'withheld', dispatched })) as LookupResult;
    return panelOf(without);
  };

  it.each([
    ['yes', 'The lookup was sent.', 'Sent'],
    ['unknown', 'The lookup may have been sent', 'Confirmed'],
    ['no', 'Nothing was sent.', 'Confirmed'],
  ] as const)('with dispatch %s says "%s", lists the fields as %s and names no subject', (dispatched, said, row) => {
    show(withheld(dispatched));
    expect(screen.getByRole('status').textContent).toContain(said);
    if (dispatched !== 'yes') expect(screen.getByRole('status').textContent).not.toContain('lookup was sent');
    expect(screen.getByText(row, { selector: 'dt' })).toBeDefined();
    expect(text()).not.toContain('Jordan Lee');
  });
});
