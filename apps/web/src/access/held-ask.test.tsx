import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AskAnswer } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { bindAskPanel } from '../ask/ask-binder.js';
import { heavyRun, okRun } from '../patterns/patterns-kit.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { createPanelRegistry, type PanelEntry } from '../workspace/panel-registry.js';
import { createToolRegistry, ToolsProvider } from '../workspace/tool-registry.js';
import { ASK_COPY } from '../ask/copy.js';
import { ACCESS_CHANGED_LINE, UNCHECKED_LINE, CLEARED_LINE } from './copy.js';
import { heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS, under } from './held-kit.js';

const unbind: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const stop of unbind.splice(0)) stop();
});

const ANSWER: AskAnswer = { answered: { intent: 'shared-devices', entities: { account: 'acc-1' }, outcome: 'complete', result: { templateId: 'shared-attribute', result: okRun(['acc-2']) } } };
const HEAVY: AskAnswer = { answered: { intent: 'shared-devices', entities: { account: 'acc-1' }, outcome: 'complete', continueToken: 'stop-token', result: { templateId: 'shared-attribute', result: heavyRun() } } };

function harness(options: { readonly identityMode?: 'none'; readonly tags?: typeof TAGS | undefined } = {}) {
  const state: ClientState = createClientState();
  state.bindSource('a');
  const record = heldRecord(state, options.identityMode === undefined ? {} : { identityMode: options.identityMode });
  const panels = createPanelRegistry();
  let registered: PanelEntry | undefined;
  unbind.push(bindAskPanel(state, { ...panels, register: (panel) => ((registered = panel), () => (registered = undefined)) }));
  let sent = 0;
  let continued = 0;
  let first: AskAnswer = ANSWER;
  let finish: ((answer: AskAnswer) => void) | undefined;
  let hold = false;
  const client = fakeClient({
    ask: async () => {
      sent += 1;
      const answer = under(first, 'tags' in options ? options.tags : TAGS);
      if (!hold) return { ok: true, value: answer };
      return new Promise((resolve) => {
        finish = (value) => resolve({ ok: true, value });
      });
    },
    askContinue: async () => {
      continued += 1;
      return { ok: true, value: under(ANSWER, TAGS) };
    },
  });
  const Content = () => {
    const Panel = registered?.content;
    return Panel === undefined ? null : <Panel />;
  };
  const panel = () => (
    <ApiClientProvider client={client}>
      <ClientStateProvider state={state}>
        <ToolsProvider registry={createToolRegistry()}>{record.within(<Content />)}</ToolsProvider>
      </ClientStateProvider>
    </ApiClientProvider>
  );
  let view: ReturnType<typeof render> | undefined;
  return {
    record,
    sent: () => sent,
    continued: () => continued,
    stopHeavy: () => (first = HEAVY),
    holdAnswer: () => (hold = true),
    answer: async (value: AskAnswer) => act(async () => finish?.(value)),
    async open(): Promise<void> {
      await act(async () => state.presentation.setAskOpen(true));
      await act(async () => {
        view = render(panel());
      });
    },
    async close(): Promise<void> {
      await act(async () => {
        view?.unmount();
        state.presentation.setAskOpen(false);
      });
    },
    async ask(): Promise<void> {
      await userEvent.type(screen.getByLabelText('Your question'), 'who shares a device?{Enter}');
    },
  };
}

const shown = () => screen.queryByText('Values taken from your question');

describe('an Ask answer held on the page when access changes', () => {
  it('is dropped with its line when the source allows something else now, and nothing is asked again', async () => {
    const h = harness();
    await h.open();
    await h.ask();
    expect(shown()).not.toBeNull();
    await h.record.change(OTHER_ALLOWANCE);
    expect(shown()).toBeNull();
    expect(screen.getByText(ACCESS_CHANGED_LINE, { selector: '.held-notice p' })).toBeTruthy();
    await h.record.change(TAGS);
    expect(shown()).toBeNull();
    expect(h.sent()).toBe(1);
  });

  it('says it could not be checked when the source was pointed elsewhere', async () => {
    const h = harness();
    await h.open();
    await h.ask();
    await h.record.change({ ...OTHER_IDENTITY, allowance: OTHER_ALLOWANCE.allowance });
    expect(shown()).toBeNull();
    expect(screen.getByText(UNCHECKED_LINE, { selector: '.held-notice p' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('stays as it was when the record is read again and the source allows the same', async () => {
    const h = harness();
    await h.open();
    await h.ask();
    await h.record.readAgain();
    expect(shown()).not.toBeNull();
  });

  it('is gone when access changed while the panel was closed', async () => {
    const h = harness();
    await h.open();
    await h.ask();
    await h.close();
    await h.record.change(OTHER_ALLOWANCE);
    await h.open();
    expect(shown()).toBeNull();
    expect(screen.getByText(ACCESS_CHANGED_LINE, { selector: '.held-notice p' })).toBeTruthy();
  });

  it('is drawn again only after the record is read, and offers Try again while that fails', async () => {
    const h = harness();
    await h.open();
    await h.ask();
    await h.close();
    const before = h.record.reads();
    h.record.fail();
    await h.open();
    expect(h.record.reads()).toBeGreaterThan(before);
    expect(shown()).toBeNull();
    expect(screen.getByText(UNCHECKED_LINE, { selector: '.held-notice p' })).toBeTruthy();
    h.record.restore();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(shown()).not.toBeNull();
    expect(h.sent()).toBe(1);
  });

  it('is read by the record first when a change was not heard before the panel is opened again', async () => {
    const h = harness();
    await h.open();
    await h.ask();
    await h.close();
    h.record.changeQuietly(OTHER_ALLOWANCE);
    await h.open();
    expect(shown()).toBeNull();
    expect(screen.getByText(ACCESS_CHANGED_LINE, { selector: '.held-notice p' })).toBeTruthy();
  });

  it('is kept and not drawn while the source has no tag, on screen or shown again, then shown under the same tag', async () => {
    const h = harness();
    await h.open();
    await h.ask();
    await h.record.change(undefined);
    expect(shown()).toBeNull();
    await h.close();
    await h.open();
    expect(shown()).toBeNull();
    expect(screen.getByText(UNCHECKED_LINE, { selector: '.held-notice p' })).toBeTruthy();
    await h.record.change(TAGS);
    expect(shown()).not.toBeNull();
  });

  it('stores nothing of an answer that arrives under another allowance, and reads the record again', async () => {
    const h = harness();
    await h.open();
    h.holdAnswer();
    await h.ask();
    h.record.changeQuietly(OTHER_ALLOWANCE);
    const before = h.record.reads();
    await h.answer(under(ANSWER, OTHER_ALLOWANCE));
    expect(shown()).toBeNull();
    expect(screen.getByText(ACCESS_CHANGED_LINE, { selector: '.held-notice p' })).toBeTruthy();
    expect(h.record.reads()).toBe(before + 1);
  });

  it('is left alone, and no record read for it, where nobody signs in', async () => {
    const h = harness({ identityMode: 'none', tags: undefined });
    await h.open();
    await h.ask();
    await h.close();
    const before = h.record.reads();
    await h.open();
    expect(shown()).not.toBeNull();
    expect(h.record.reads()).toBe(before);
  });

  it('is dropped with its line, and offers nothing to try again, where it arrived while the source had no tag', async () => {
    const h = harness({ tags: undefined });
    await h.record.change(undefined);
    await h.open();
    await h.ask();
    expect(shown()).toBeNull();
    await h.record.change(TAGS);
    expect(shown()).toBeNull();
    expect(screen.getAllByText(UNCHECKED_LINE).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('going on from a heavy stop', () => {
  async function stopped() {
    const h = harness();
    h.stopHeavy();
    await h.open();
    await h.ask();
    return h;
  }
  const go = () => screen.getByRole('button', { name: ASK_COPY.continue });

  it('reads the record first and sends nothing once the source allows something else', async () => {
    const h = await stopped();
    h.record.changeQuietly(OTHER_ALLOWANCE);
    await userEvent.click(go());
    expect(h.continued()).toBe(0);
    expect(screen.getByText(ACCESS_CHANGED_LINE, { selector: '.held-notice p' })).toBeTruthy();
  });

  it('sends nothing while the record cannot be read, and keeps the stop to go on from later', async () => {
    const h = await stopped();
    h.record.fail();
    await userEvent.click(go());
    expect(h.continued()).toBe(0);
    expect(screen.getByText(UNCHECKED_LINE, { selector: '.held-notice p' })).toBeTruthy();
    h.record.restore();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await userEvent.click(go());
    expect(h.continued()).toBe(1);
    expect(shown()).not.toBeNull();
  });
});
