import { act, fireEvent, screen, within } from '@testing-library/react';
import { vi } from 'vitest';
import type { GraphEdge, GraphNode } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { recordingClient } from '../api/recording-client.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { bindBuiltInEvidence } from '../evidence/built-in.js';
import { bindBuiltInInspector } from '../inspector/built-in-tabs.js';
import { createMenuRegistry } from '../workspace/menu-registry.js';
import { registerBuiltInMenuItems } from '../workspace/built-in-menu-items.js';
import { createSelectionActionRegistry } from '../workspace/selection-actions.js';
import { bindBuiltInCompare } from '../compare/built-in.js';
import { bindPathsActions } from '../paths/paths-actions.js';
import { createPanelRegistryFor } from '../workspace/panel-registry.js';
import { builtInKeyBindings, me, renderApp, source, stubFactory } from '../test-utils.js';
import type { Platform } from '../workspace/key-spec.js';
import { registerBuiltInSlots } from '../workspace/built-in-slots.js';
import { loadGraph } from '../workspace/context-menu-kit.js';
import { createSlotRegistry } from '../workspace/slots.js';
import { createToolRegistry } from '../workspace/tool-registry.js';
import { registerTable } from './register-table.js';
import { registerTableTool } from './table-tool.js';
import type { Pack } from './table-kit.js';

/** With `bound`, the canvas's own menu items and bar actions are registered as the app registers them. */
export async function tableWorkspace(pack: Pack, nodes: readonly GraphNode[], edges: readonly GraphEdge[], answers: Partial<ApiClient> = {}, platform: Platform = 'mac', bound = false) {
  const calls: string[] = [];
  /** Each call with what it was given; a signal to cancel it reads as an empty object. */
  const requests: string[] = [];
  const client = recordingClient(
    fakeClient({
      getProfile: async () => ({ ok: true, value: pack.profile }),
      getMe: async () => ({ ok: true, value: me() }),
      getSources: async () => ({ ok: true, value: { items: [source('a')], nextCursor: null } }),
      ...answers,
    }),
    (name, args) => {
      calls.push(name);
      requests.push(`${name} ${JSON.stringify(args)}`);
    },
  );
  const state = createClientState();
  loadGraph(state, nodes, edges);
  const slots = createSlotRegistry();
  const factory = stubFactory();
  registerBuiltInSlots(slots);
  const panels = createPanelRegistryFor(state);
  const { inspector } = bindBuiltInInspector(state, panels);
  const menus = createMenuRegistry();
  const { evidence } = bindBuiltInEvidence(state, panels, inspector, menus);
  registerTable(slots, { inspector, evidence }, menus);
  const tools = createToolRegistry();
  registerTableTool(tools, state);
  const actions = createSelectionActionRegistry();
  if (bound) {
    registerBuiltInMenuItems(menus);
    bindBuiltInCompare(state, panels, menus, actions, evidence);
    bindPathsActions(state, menus, actions);
  }
  renderApp('/explore', client, state, slots, factory.create, actions, tools, menus, panels, builtInKeyBindings(platform), undefined, evidence);
  await settle();
  return { state, calls, requests, client, renderers: factory.made, inspector, evidence, actions, menus };
}

export const settle = async (): Promise<void> => {
  await act(async () => void (await Promise.resolve()));
  await act(async () => void (await Promise.resolve()));
};

export const toggle = (): HTMLElement => screen.getByRole('button', { name: /^Table(?: ·.*)?$/ });
export const drawer = (): HTMLElement | null => screen.queryByRole('region', { name: 'Table' });
export const open = (): void => void fireEvent.click(toggle());
export const rowTitles = (): string[] => within(screen.getByRole('grid')).queryAllByRole('rowheader').map((cell) => cell.querySelector('.table-value')?.textContent ?? '');
export const tabNames = (): string[] => screen.getAllByRole('tab').map((tab) => tab.textContent ?? '');
export const press = (state: ClientState, change: (state: ClientState) => void): void => void act(() => change(state));

/** Runs what is due in the next few frames; for tests with fake timers. */
export const frames = (): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(80)));

export function found(selector: string, inside: ParentNode = document): HTMLElement {
  const element = inside.querySelector(selector);
  if (!(element instanceof HTMLElement)) throw new Error(`nothing matches ${selector}`);
  return element;
}

export function rowAt(at: number): HTMLElement {
  const row = within(screen.getByRole('grid')).getAllByRole('row')[at + 1];
  if (row === undefined) throw new Error(`no row ${at}`);
  return row;
}
