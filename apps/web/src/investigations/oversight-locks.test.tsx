import { act, configure, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserAgentRunOptions, bindAgentRun } from '../agent-run/agent-binder.js';
import { registerAiControls } from '../ai/register-ai-controls.js';
import type { ApiClient } from '../api/client.js';
import { registerExport } from '../exports/register-export.js';
import { registerInvestigationMenu } from '../lifecycle/register-menu.js';
import { createClientState } from '../state/client-state.js';
import { aiStatus, renderApp, stubFactory } from '../test-utils.js';
import { registerBuiltInSlots } from '../workspace/built-in-slots.js';
import { createPanelRegistryFor } from '../workspace/panel-registry.js';
import { createSlotRegistry } from '../workspace/slots.js';
import { oversightClient } from './oversight-test-data.js';
import { INVESTIGATION_A, INVESTIGATION_B } from './test-data.js';

beforeAll(() => configure({ reactStrictMode: true }));
afterAll(() => configure({ reactStrictMode: false }));

const WORDS = 'Not available in oversight. You can explore, but cannot save, export or use AI features.';
/** Every call that would save, export or send another person's work to a model. */
const FORBIDDEN = [
  'saveDraft', 'saveView', 'listViews', 'restoreView', 'renameView', 'deleteView', 'renameInvestigation', 'changeInvestigationStatus', 'deleteInvestigation', 'createExport', 'downloadExport', 'createEvidencePack',
  'ask', 'askContinue', 'assistantTurn', 'assistantThread', 'summarize', 'copyToNotes', 'readAiNotes', 'readScreening', 'getAgentPlan', 'startAgentRun', 'getAgentRunStatus', 'getSavedCheckedList', 'saveCheckedList', 'savePattern',
  'lookupDestinations', 'lookupPrepare', 'lookupSend',
] as const satisfies readonly (keyof ApiClient)[];

/** The workspace with the header controls the app registers, over a client that notes every call of the list above. */
function workspace(path: string) {
  const made: string[] = [];
  const { client: base } = oversightClient({ getAiStatus: async () => ({ ok: true, value: { ...aiStatus({ ask: true, summary: true, assistant: 200 }), agent: { available: true } } }) });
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
});
