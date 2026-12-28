import { createContext, useContext, type ComponentType, type ReactNode } from 'react';
import type { ClientState } from '../state/client-state.js';
import { createStore, readable, useStoreSelector, type ReadableStore } from '../state/store.js';
import { PANEL_INITIAL_WIDTH } from './panel-limits.js';

type PanelPlacement =
  | { readonly kind: 'dock' }
  /** Shown over the canvas, `top` px below its top and `inset` px from the given side (the panel gap when none is given), or beside the floating panel `beside` names: the gap, that panel's drawn width and the gap again. */
  | { readonly kind: 'floating'; readonly side: 'left' | 'right'; readonly top: number; readonly inset?: number; readonly beside?: string };

export interface PanelEntry {
  readonly id: string;
  readonly title: string;
  readonly placement: PanelPlacement;
  /** The width when none was stored; the panel is drawn within the limits of the moment. */
  readonly initialWidth?: number;
  /** The widest the panel may be drawn in the dock, in place of the usual maximum; it is still held to half the workspace. */
  readonly maxWidth?: number;
  /** The widest a floating panel may be drawn, as a share of the window's width (0 to 1) in place of the usual maximum; it is still held to the space the canvas has left. */
  readonly widestShareOfWindow?: number;
  readonly content: ComponentType;
  /** True for a panel that itself covers what came from the source; any other panel is taken out of the document while the source is covered. */
  readonly coversOwnContent?: boolean;
}

/** A panel as listed: the registration number is new each time a panel is registered, also for an ID registered before. */
export interface RegisteredPanel extends PanelEntry {
  readonly initialWidth: number;
  readonly registration: number;
}

export type PanelErrorCode = 'PANEL_TAKEN' | 'DOCK_TAKEN';

export class PanelError extends Error {
  constructor(
    readonly code: PanelErrorCode,
    readonly panelId: string,
  ) {
    super(`${code}: ${panelId}`);
    this.name = 'PanelError';
  }
}

export interface PanelRegistry {
  /** In registration order, so a panel registered later is layered above one registered earlier. */
  readonly view: ReadableStore<readonly RegisteredPanel[]>;
  /** Adds a panel and returns the function that takes out that registration only. An ID registered, or a second panel for the dock, is refused. */
  register(entry: PanelEntry): () => void;
  /** Moves a registered panel without registering it again, so what the panel holds (its state, its focus, its collapsed state) stays. Does nothing for an ID that is not registered. */
  place(id: string, placement: PanelPlacement): void;
}

export interface PanelRegistryOptions {
  /** Called when a registration is taken out, with the panel as it was registered; not called for a remover that is stale. */
  readonly onRemoved?: (panel: RegisteredPanel) => void;
}

export function createPanelRegistry(options: PanelRegistryOptions = {}): PanelRegistry {
  const store = createStore<readonly RegisteredPanel[]>([]);
  const registrations: Array<{ readonly token: symbol; readonly panel: RegisteredPanel }> = [];
  let registered = 0;
  return {
    view: readable(store),
    place(id, placement) {
      const at = registrations.findIndex(({ panel }) => panel.id === id);
      const held = registrations[at];
      if (held === undefined) return;
      registrations[at] = { token: held.token, panel: { ...held.panel, placement } };
      store.setState(registrations.map(({ panel }) => panel));
    },
    register(entry) {
      if (registrations.some(({ panel }) => panel.id === entry.id)) throw new PanelError('PANEL_TAKEN', entry.id);
      if (entry.placement.kind === 'dock' && registrations.some(({ panel }) => panel.placement.kind === 'dock')) throw new PanelError('DOCK_TAKEN', entry.id);
      const token = Symbol(entry.id);
      registered += 1;
      registrations.push({ token, panel: { ...entry, initialWidth: entry.initialWidth ?? PANEL_INITIAL_WIDTH, registration: registered } });
      store.setState(registrations.map(({ panel }) => panel));
      return () => {
        const at = registrations.findIndex((registration) => registration.token === token);
        const removed = registrations[at];
        if (removed === undefined) return;
        registrations.splice(at, 1);
        store.setState(registrations.map(({ panel }) => panel));
        options.onRemoved?.(removed.panel);
      };
    },
  };
}

/** A registry that lets go of a panel's collapsed state when the panel is taken out, so one registered again opens expanded. */
export function createPanelRegistryFor(state: ClientState): PanelRegistry {
  return createPanelRegistry({ onRemoved: (panel) => state.presentation.clearPanelCollapsed(panel.id, panel.registration) });
}

const PanelsContext = createContext<PanelRegistry | undefined>(undefined);

export function PanelsProvider({ registry, children }: { readonly registry: PanelRegistry; readonly children: ReactNode }) {
  return <PanelsContext.Provider value={registry}>{children}</PanelsContext.Provider>;
}

export function usePanelRegistry(): PanelRegistry {
  const registry = useContext(PanelsContext);
  if (registry === undefined) throw new Error('the panels are not provided');
  return registry;
}

const NO_PANELS: ReadableStore<readonly RegisteredPanel[]> = readable(createStore<readonly RegisteredPanel[]>([]));

/** Whether a panel is registered, false where the panels are not provided (a part drawn on its own): for what only reacts to another panel being there. */
export function usePanelRegistered(id: string): boolean {
  const registry = useContext(PanelsContext);
  return useStoreSelector(registry === undefined ? NO_PANELS : registry.view, (panels) => panels.some((panel) => panel.id === id));
}

export function usePanels(): readonly RegisteredPanel[] {
  return useStoreSelector(usePanelRegistry().view, (panels) => panels);
}
