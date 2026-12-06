import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createPanelRegistry, usePanels } from '../workspace/panel-registry.js';
import { PanelsProvider } from '../workspace/panel-registry.js';
import { found, REGISTRY } from './lookup-fixtures.js';
import { bindLookupPanel } from './lookup-binder.js';
import type { PanelOutcome, PanelState } from './lookup-flow.js';
import { LookupPanel } from './lookup-panel.js';
import { createLookupStore } from './lookup-store.js';
import { LOOKUP_MAX_STRING_CHARACTERS, type LookupSendResponse } from '@neburyx/contracts';

const answer = (over: Partial<LookupSendResponse> = {}): LookupSendResponse => ({ ...found(), ...over }) as LookupSendResponse;
const state = (outcome: PanelOutcome): PanelState => ({
  subject: 'Jordan Lee (synthetic)',
  destination: { id: REGISTRY.id, label: REGISTRY.label, host: REGISTRY.host },
  confirmedAt: '2026-12-05T22:21:30.000Z',
  parameterNames: ['name', 'country'],
  outcome,
});
const item = (number: number, of: number, lines: { indent: number; text: string }[], truncated: string[] = []) => ({ number, of, origin: 'external' as const, provenance: { provider: 'x', retrievedAt: '2026-12-05T22:21:00.000Z' }, lines, truncated });
const show = (panel: PanelState, onClose = vi.fn()) => {
  render(<LookupPanel state={panel} onClose={onClose} />);
  return onClose;
};
const text = () => document.body.textContent ?? '';

describe('a found answer', () => {
  const three = answer({
    retrievedAt: '2026-12-05T22:21:00.000Z',
    sizeBytes: 1025,
    items: [
      item(1, 3, [{ indent: 0, text: 'Registered business: Lee Holdings Ltd' }, { indent: 0, text: 'Status: Active since 2019' }]),
      item(2, 3, [{ indent: 0, text: 'Officers:' }, { indent: 1, text: '1: Alex Example · director' }, { indent: 1, text: '2026: filed' }, { indent: 2, text: 'when: now: later' }]),
      item(3, 3, [{ indent: 0, text: `Notes: ${'x'.repeat(30)}` }], ['Notes']),
    ],
  });

  it('shows the subject, the banner, where it came from, what was sent, the label, the note, the footer and Close', () => {
    show(state({ kind: 'answer', answer: three }));
    expect(screen.getByRole('heading', { name: 'Outside lookup' })).toBeTruthy();
    expect(text()).toContain('Jordan Lee (synthetic)');
    expect(text()).toContain('Untrusted');
    expect(text()).toContain('Not source evidence. Not added to the graph. Not read by the Assistant or by Look for me.');
    expect(text()).toContain('lookup.example.test');
    expect(text()).toContain('22:21 UTC · 2 KB');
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
    expect(within(second).getByText('1: Alex Example · director').getAttribute('style')).toContain('--lookup-indent: 0');
    expect(within(screen.getByRole('region', { name: 'Item 1 of 3' })).getByText('Lee Holdings Ltd')).toBeTruthy();
    const third = screen.getByRole('region', { name: 'Item 3 of 3' });
    expect(third.textContent).toContain('Truncated');
    expect(third.textContent).toContain(`cut at ${LOOKUP_MAX_STRING_CHARACTERS.toLocaleString('en-US')} characters`);
    expect(screen.getByRole('region', { name: 'Item 1 of 3' }).textContent).not.toContain('Truncated');
  });

  it('counts the size in kilobytes of 1,024 bytes, rounded up, and writes zero only for zero bytes', () => {
    for (const [bytes, kb] of [[0, '0 KB'], [1, '1 KB'], [1024, '1 KB'], [1025, '2 KB']] as const) {
      const { unmount } = render(<LookupPanel state={state({ kind: 'answer', answer: answer({ sizeBytes: bytes, retrievedAt: '2026-12-05T22:21:00.000Z' }) })} onClose={() => undefined} />);
      expect(text()).toContain(`22:21 UTC · ${kb}`);
      unmount();
    }
  });

  it('shows markup, a link and a script as text: no element, no link, no image, nothing fetched', () => {
    const fetching = vi.spyOn(globalThis, 'fetch');
    const hostile = answer({ items: [item(1, 1, [{ indent: 0, text: 'note: <a href="https://evil.test">x</a> <script>run()</script> <img src="https://evil.test/p.png"> [t](https://evil.test)' }])] });
    show(state({ kind: 'answer', answer: hostile }));
    expect(text()).toContain('<a href="https://evil.test">x</a> <script>run()</script> <img src="https://evil.test/p.png"> [t](https://evil.test)');
    expect(document.querySelector('a, script, img, iframe')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(fetching).not.toHaveBeenCalled();
    fetching.mockRestore();
  });

  it('closes on Close, on the ×, and on Escape', async () => {
    const user = userEvent.setup();
    const closed = show(state({ kind: 'answer', answer: three }));
    const [cross, footer] = screen.getAllByRole('button', { name: 'Close' });
    if (cross === undefined || footer === undefined) throw new Error('a Close button is missing');
    await user.click(cross);
    await user.click(footer);
    await user.keyboard('{Escape}');
    expect(closed).toHaveBeenCalledTimes(3);
  });
});

describe('an answer that holds no text', () => {
  const none = (over: Partial<LookupSendResponse>, kind: PanelOutcome = { kind: 'answer', answer: answer() }) => state(kind.kind === 'answer' ? { kind: 'answer', answer: { ...(({ items: _items, ...rest }) => rest)(answer()), ...over } as LookupSendResponse } : kind);

  it('O1: not found says so with the host, and the size is 0 KB only for zero bytes', () => {
    show(none({ outcome: 'not-found', sizeBytes: 0, retrievedAt: '2026-12-05T22:21:00.000Z' }));
    expect(text()).toContain('Nothing found');
    expect(text()).toContain('lookup.example.test had no match for the fields sent. This does not mean the subject is clear.');
    expect(text()).toContain('22:21 UTC · 0 KB');
    expect(text()).toContain('This result is not saved. Closing discards it.');
    expect(text()).not.toContain('Untrusted');
  });

  it.each([undefined, 'invalid-answer' as const])('O2: unavailable (sub-code %s) says the same and shows no code', (code) => {
    show(none({ outcome: 'unavailable', code: code ?? 'connect-failed', sizeBytes: 0 }));
    expect(text()).toContain('Could not get an answer');
    expect(text()).toContain('The destination was unavailable. Nothing was returned.');
    expect(text()).not.toMatch(/connect-failed|invalid-answer| KB/);
  });

  it.each([10, 25])('O3: timed out names the configured %i seconds', (seconds) => {
    show(none({ outcome: 'timed-out', timeoutSeconds: seconds, sizeBytes: 0 }));
    expect(text()).toContain(`The destination did not answer within ${seconds} seconds. Nothing was returned.`);
    expect(text()).not.toMatch(/ KB/);
  });

  it('O4: cancelled after the send says the request had gone', () => {
    show(none({}, { kind: 'cancelled' }));
    expect(text()).toContain('Lookup cancelled');
    expect(text()).toContain('You cancelled it. The request had already been sent; nothing was returned.');
  });

  it.each([16, 40])('O5: too large names the configured %i KiB', (kib) => {
    show(none({ outcome: 'too-large', maxResultKiB: kib, sizeBytes: 0 }));
    expect(text()).toContain(`The answer was larger than the ${kib} KiB allowed, so it was not read. Nothing was returned.`);
    expect(text()).not.toMatch(/ KB/);
  });

  it('O6: unconfirmed shows the chip, the time as unconfirmed and no result, and offers nothing but Close', () => {
    show(none({}, { kind: 'unconfirmed' }));
    expect(text()).toContain('22:21 UTC · unconfirmed');
    expect(screen.getAllByText('Unconfirmed').length).toBeGreaterThan(0);
    expect(text()).toContain('Sent, but the result can’t be shown');
    expect(text()).toContain('The lookup was sent. Its result is not shown because the audit log could not record it. The record shows this lookup as unconfirmed.');
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Close', 'Close']);
  });

  it('O8: a failure the flow could not classify says the lookup did not complete, claims nothing of the destination, and has Confirmed in place of Sent', () => {
    show(none({}, { kind: 'no-answer' }));
    expect(text()).toContain('The lookup did not complete. Nothing was returned.');
    expect(text()).toContain('The request failed before an answer came back. Try again, or tell your administrator if it keeps happening.');
    expect(text()).toContain('Confirmedname, country · 22:21 UTC');
    expect(text()).not.toMatch(/unavailable|Sent|KB/);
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
    store.showPanel(state({ kind: 'cancelled' }));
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
    const { unmount } = render(<LookupPanel state={state({ kind: 'cancelled' })} onClose={() => undefined} />);
    expect(inspector.hasAttribute('inert')).toBe(true);
    unmount();
    expect(inspector.hasAttribute('inert')).toBe(false);
    inspector.remove();
  });
});
