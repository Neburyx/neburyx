import { createStore, readable, type ReadableStore } from '../state/store.js';
import { createContext, useContext } from 'react';
import { createInspectorTabRegistry, createNeighborRowRegistry, type InspectorTabRegistry, type NeighborRowRegistry } from './inspector-tabs.js';

/** An entity whose inspector was asked for by choice: the panel takes the focus once, and closing it gives the focus back to `back`. */
interface Summons {
  readonly key: string;
  readonly back: () => HTMLElement | null;
  /** False until the panel has taken the focus. */
  readonly arrived: boolean;
}

export interface Inspector {
  readonly tabs: InspectorTabRegistry;
  /** Rows a later feature adds to the Overview's sourced relationship ends section. */
  readonly neighborRows: NeighborRowRegistry;
  /** The entity whose inspector the person closed; it stays closed until the selection changes to another single entity. */
  readonly dismissed: ReadableStore<string | undefined>;
  /** The entity the inspector last showed; it stays the shown entity while one of its drawn relationships is the one selected element. Set by the binder. */
  readonly anchor: ReadableStore<string | undefined>;
  setAnchor(key: string | undefined): void;
  dismiss(key: string): void;
  clearDismissal(): void;
  readonly summons: ReadableStore<Summons | undefined>;
  /** Opens the inspector of an entity by choice, also one the person closed; the selection decides, as always, that it is the shown one. */
  summon(key: string, back: () => HTMLElement | null): void;
  arrive(): void;
  forget(): void;
}

export function createInspector(): Inspector {
  const dismissed = createStore<string | undefined>(undefined);
  const anchor = createStore<string | undefined>(undefined);
  const summons = createStore<Summons | undefined>(undefined);
  return {
    tabs: createInspectorTabRegistry(),
    neighborRows: createNeighborRowRegistry(),
    dismissed: readable(dismissed),
    anchor: readable(anchor),
    setAnchor: (key) => anchor.setState(key),
    dismiss: (key) => dismissed.setState(key),
    clearDismissal: () => dismissed.setState(undefined),
    summons: readable(summons),
    summon(key, back) {
      summons.setState({ key, back, arrived: false });
      dismissed.setState(undefined);
    },
    arrive() {
      const held = summons.getState();
      if (held !== undefined) summons.setState({ ...held, arrived: true });
    },
    forget: () => summons.setState(undefined),
  };
}

export const InspectorContext = createContext<Inspector | undefined>(undefined);

export function useInspector(): Inspector {
  const inspector = useContext(InspectorContext);
  if (inspector === undefined) throw new Error('the inspector is not provided');
  return inspector;
}
