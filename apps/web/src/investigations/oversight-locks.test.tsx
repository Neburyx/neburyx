import { act, configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserAgentRunOptions, bindAgentRun } from '../agent-run/agent-binder.js';
import { registerAiControls } from '../ai/register-ai-controls.js';
import { ASSISTANT_COPY } from '../assistant/copy.js';
import type { ApiClient } from '../api/client.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { registerExport } from '../exports/register-export.js';
import { registerInvestigationMenu } from '../lifecycle/register-menu.js';
import { createClientState } from '../state/client-state.js';
import { aiStatus, renderApp, stubFactory } from '../test-utils.js';
import { registerBuiltInSlots } from '../workspace/built-in-slots.js';
import { createPanelRegistryFor } from '../workspace/panel-registry.js';
import { createSlotRegistry } from '../workspace/slots.js';
import { NOT_FOUND_TITLE, openingOver } from './messages.js';
import { MINE, oversightClient, oversightOf, reviewer, THEIRS } from './oversight-test-data.js';
import { elementKey } from '../state/keys.js';
import { INVESTIGATION_A, INVESTIGATION_B, knowing } from './test-data.js';

beforeAll(() => configure({ reactStrictMode: true }));
afterAll(() => configure({ reactStrictMode: false }));

const WORDS = 'Not available in oversight. You can explore, but cannot save, export or use AI features.';
/** Every call that would save, export or send another person's work to a model. */
const FORBIDDEN = [
  'saveDraft', 'saveView', 'listViews', 'restoreView', 'renameView', 'deleteView', 'renameInvestigation', 'changeInvestigationStatus', 'deleteInvestigation', 'createExport', 'downloadExport', 'createEvidencePack',
  'ask', 'askContinue', 'assistantTurn', 'assistantThread', 'summarize', 'copyToNotes', 'readAiNotes', 'readScreening', 'getAgentPlan', 'startAgentRun', 'getAgentRunStatus', 'getSavedCheckedList', 'saveCheckedList', 'savePattern', 'copyPattern', 'changePattern', 'deletePattern',
  'lookupDestinations', 'lookupPrepare', 'lookupSend',
] as const satisfies readonly (keyof ApiClient)[];

/** The workspace with the header controls the app registers, over a client that notes every call of the list above. */
function workspace(path: string, overrides: Partial<ApiClient> = {}) {
  const made: string[] = [];
  const { client: base } = oversightClient({ getAiStatus: async () => ({ ok: true, value: { ...aiStatus({ ask: true, summary: true, assistant: 200 }), agent: { available: true } } }), ...overrides });
  const client = { ...base };
  for (const name of FORBIDDEN) {
    const call = base[name] as (...args: readonly unknown[]) => unknown;
    Object.assign(client, { [name]: (...args: readonly unknown[]) => (made.push(name === 'saveDraft' ? `${name} ${String(args[0])}` : name), call(...args)) });
  }
  const state = createClientState();
  const slots = createSlotRegistry();
  const panels = createPanelRegistryFor(state);
  registerBuiltInSlots(slots);
  registerInvestigationMenu(slots, client);
  registerExport(slots, client);
  registerAiControls(slots);
  bindAgentRun(state, panels, slots, client, browserAgentRunOptions());
  return { ...renderApp(path, client, state, slots, stubFactory().create, undefined, undefined, undefined, panels), state, made };
}

const header = (): HTMLElement => screen.getByRole('banner', { name: 'Investigation' });
const control = (name: string): HTMLElement => within(header()).getByRole('button', { name });
const described = (element: HTMLElement): string => (element.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
const CONTROLS = ['Ask', 'Assistant', 'Summarize', 'Look for me', 'Views', 'Export', 'Save', 'Investigation menu'];

describe('the controls of an oversight open', () => {
  it.each(CONTROLS)('locks %s: it can be reached, says why, and does nothing', async (name) => {
    const { made } = workspace(`/explore/oversight/${INVESTIGATION_B}`);
    await screen.findByRole('heading', { name: 'Their case', level: 1 });
    const button = await screen.findByRole('button', { name });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(described(button)).toBe(WORDS);
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    const user = userEvent.setup();
    await user.click(button);
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(made).toEqual([]);
  });

  it('gives every control of an own investigation back once the person leaves for it', async () => {
    const { router } = workspace(`/explore/oversight/${INVESTIGATION_B}`);
    await screen.findByRole('heading', { name: 'Their case', level: 1 });
    await act(async () => router.navigate(`/explore/${INVESTIGATION_A}`));
    await screen.findByRole('heading', { name: 'My own case', level: 1 });
    for (const name of CONTROLS.filter((name) => name !== 'Look for me')) {
      const button = await screen.findByRole('button', { name });
      expect([name, button.getAttribute('aria-disabled'), (button as HTMLButtonElement).disabled]).toEqual([name, null, false]);
    }
    expect(control('Look for me').getAttribute('aria-disabled')).toBeNull();
    expect(screen.queryByText(WORDS.split('. ')[0] + '.')).toBeNull();
  });

  const refusedOpen = { readOversight: async () => ({ ok: false as const, failure: { code: 'NOT_FOUND' as const, message: 'Not found.', retryable: false, traceId: 'tr-1' } }) };

  it('keeps one\'s own work the server would not keep, held off screen, through its refused oversight address and the leaving of that page', async () => {
    const own = knowing([MINE]).client;
    const { router, state } = workspace(`/explore/${INVESTIGATION_A}`, {
      getMe: async () => ({ ok: true, value: { ...reviewer(), sources: reviewer().sources.map((source) => ({ ...source, access: 'first' })) } }),
      readOversight: async () => ({ ok: false, failure: { code: 'NOT_FOUND', message: 'No such investigation.', retryable: false, traceId: 'tr-3' } }),
      saveDraft: async () => ({ ok: false, failure: { code: 'INVALID_REQUEST', message: 'Too much.', retryable: false, traceId: 'tr-9', details: { reason: 'draft-over-read-limit' } } }),
      getInvestigation: async (id) => {
        const read = await own.getInvestigation(id);
        return read.ok ? { ok: true, value: { ...read.value, access: 'first', reusable: false, basis: 'b1' } } : read;
      },
      getEntity: async (ref, options) => ({ ...(await own.getEntity(ref, options)), access: 'first' }),
      readRefs: async (request) => ({ ok: true, value: { nodes: request.entities.length === 0 ? [] : [MINE.node], edges: [], missing: { entities: [], edges: [] }, access: 'first' } }),
    });
    await screen.findByRole('heading', { name: 'My own case', level: 1 });
    act(() => state.hide([elementKey(MINE.node.ref)]));
    await act(async () => router.navigate('/investigations'));
    act(() => state.conceal(INVESTIGATION_A));
    await draftSyncOf(state, own).written(INVESTIGATION_A);
    await act(async () => router.navigate(`/explore/oversight/${INVESTIGATION_A}`));
    await screen.findByRole('heading', { name: NOT_FOUND_TITLE });
    await act(async () => router.navigate('/investigations'));
    await act(async () => router.navigate(`/explore/${INVESTIGATION_A}`));
    await screen.findByRole('heading', { name: 'My own case', level: 1 });
    await waitFor(() => expect(state.presentation.view.getState().hidden.size).toBe(1));
  });

  it.each([
    ['their own, asked for as another\'s', INVESTIGATION_A],
    ['another\'s', INVESTIGATION_B],
  ])('writes what is unsaved of one\'s own and keeps it where an open of %s is refused', async (_name, asked) => {
    const { router, state, made } = workspace(`/explore/${INVESTIGATION_A}`, refusedOpen);
    await screen.findByRole('heading', { name: 'My own case', level: 1 });
    act(() => state.presentation.setPosition(elementKey(MINE.node.ref), { x: 40, y: 2 }));
    await act(async () => router.navigate(`/explore/oversight/${asked}`));
    await screen.findByRole('heading', { name: NOT_FOUND_TITLE });
    expect(made).toContain(`saveDraft ${INVESTIGATION_A}`);
    await act(async () => router.navigate('/investigations'));
    expect(state.investigation.getState().id).toBe(INVESTIGATION_A);
  });

  it('closes an AI panel left open over the person\'s own investigation', async () => {
    const { router, state, made } = workspace(`/explore/${INVESTIGATION_A}`);
    await screen.findByRole('heading', { name: 'My own case', level: 1 });
    act(() => {
      state.presentation.setSummaryOpen(true);
      state.presentation.setAssistantOpen(true);
      state.presentation.setAgentOpen(true);
    });
    made.length = 0;
    await act(async () => router.navigate(`/explore/oversight/${INVESTIGATION_B}`));
    await screen.findByRole('heading', { name: 'Their case', level: 1 });
    const view = state.presentation.view.getState();
    expect([view.askOpen, view.assistantOpen, view.summaryOpen, view.agentOpen]).toEqual([false, false, false, false]);
    // what was left unsaved of one's own is written as it is left
    expect(made.filter((call) => call !== `saveDraft ${INVESTIGATION_A}`)).toEqual([]);
  });

  it.each(['setAskOpen', 'setSummaryOpen', 'setAssistantOpen', 'setAgentOpen'] as const)('closes a panel opened by %s while the answer was still awaited, and sends nothing of theirs to a model', async (open) => {
    let answer = (): void => undefined;
    const held = new Promise<void>((resolve) => (answer = resolve));
    const { router, state, made } = workspace(`/explore/${INVESTIGATION_A}`, { readOversight: async () => held.then(() => ({ ok: true as const, value: oversightOf(THEIRS.investigation) })) });
    await screen.findByRole('heading', { name: 'My own case', level: 1 });
    await act(async () => router.navigate(`/explore/oversight/${INVESTIGATION_B}`));
    expect((await screen.findByText(openingOver('My own case'))).getAttribute('role')).toBe('status');
    act(() => state.presentation[open](true));
    await act(async () => undefined);
    made.length = 0;
    await act(async () => answer());
    await screen.findByRole('heading', { name: 'Their case', level: 1 });
    const view = state.presentation.view.getState();
    expect([view.askOpen, view.assistantOpen, view.summaryOpen, view.agentOpen]).toEqual([false, false, false, false]);
    expect(made.filter((call) => call !== `saveDraft ${INVESTIGATION_A}`)).toEqual([]);
  });

  it('shuts a panel that something opens over the other person\'s investigation, the screening one included', async () => {
    const { state, made } = workspace(`/explore/oversight/${INVESTIGATION_B}`);
    await screen.findByRole('heading', { name: 'Their case', level: 1 });
    act(() => {
      state.presentation.openScreening('0192f000-0000-7000-8000-00000000abcd');
      state.presentation.setAgentOpen(true);
    });
    await act(async () => undefined);
    const view = state.presentation.view.getState();
    expect([view.agentOpen, view.screeningId]).toEqual([false, undefined]);
    expect(screen.queryByRole('button', { name: 'Saved checked list' })).toBeNull();
    expect(made).toEqual([]);
  });

  it('goes to the Assistant page from an oversight open with nothing held, and asks nothing of theirs', async () => {
    const { router, made } = workspace(`/explore/oversight/${INVESTIGATION_B}`);
    await screen.findByRole('heading', { name: 'Their case', level: 1 });
    await act(async () => router.navigate('/assistant'));
    expect(await screen.findByRole('heading', { name: ASSISTANT_COPY.pageNeedsInvestigationTitle })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/assistant');
    expect(made).toEqual([]);
  });
});
