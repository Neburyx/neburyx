// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeClient } from '../api/fake-client.js';
import { createClientState } from '../state/client-state.js';
import { createPanelRegistry } from '../workspace/panel-registry.js';
import { createSlotRegistry } from '../workspace/slots.js';
import { AGENT_PANEL_ID, bindAgentRun } from './agent-binder.js';
import { manualTimers } from './agent-test-kit.js';

const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };

describe('the binding of the run view', () => {
  it('puts the button in its slot, registers the panel only while it is open, and takes both out again', () => {
    const state = createClientState();
    const panels = createPanelRegistry();
    const slots = createSlotRegistry();
    const { unbind } = bindAgentRun(state, panels, slots, fakeClient(), { storage, timers: manualTimers(), newKey: () => 'k' });
    expect(slots.view.getState().has('look-for-me')).toBe(true);
    expect(panels.view.getState().map((panel) => panel.id)).toEqual([]);
    state.presentation.setAgentOpen(true);
    expect(panels.view.getState().map((panel) => panel.id)).toEqual([AGENT_PANEL_ID]);
    state.presentation.setAskOpen(true);
    expect(panels.view.getState().map((panel) => panel.id)).toEqual([]);
    state.presentation.setAgentOpen(true);
    unbind();
    expect(slots.view.getState().has('look-for-me')).toBe(false);
    expect(panels.view.getState()).toEqual([]);
  });
});

describe("the run view's code", () => {
  it('imports nothing of the server or its extensions, and reads no value from an agent route', () => {
    const session = readFileSync(join(import.meta.dirname, 'run-session.ts'), 'utf8');
    expect(session.match(/result\.value\.[\w.]+/g)).toEqual(['result.value.runId', 'result.value.outcome']);
    // the reads it steers a run by live in the gate's folder, which takes a count of the leads and nothing of them
    const reads = readFileSync(join(import.meta.dirname, '../access/kept-reads.ts'), 'utf8');
    expect(reads.match(/result\.value\.lead[\w.]*/g)).toEqual(['result.value.leads.length', 'result.value.leadsNotShown']);
    const directory = import.meta.dirname;
    for (const name of readdirSync(directory).filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))) {
      const text = readFileSync(join(directory, name), 'utf8');
      expect(text, name).not.toMatch(/from '[^']*(?:services\/api|\/ee\/|@neburyx\/ee)/);
      if (name !== 'run-session.ts') expect(text, name).not.toMatch(/getAgentRunResult|\/result\b/);
    }
  });
});
