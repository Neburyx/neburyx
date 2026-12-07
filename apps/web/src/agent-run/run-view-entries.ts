import type { ComponentType } from 'react';
import { createStore, readable, type ReadableStore } from '../state/store.js';

/** The tabs of an ended run whose body another part of the app builds: the leads and the checked list. */
export type RunViewEntryName = 'leads' | 'checked-list';

/** What a body is handed: the run, and the mask the viewer reads under now, which every value it shows follows; never the mask the run was bound to. */
export interface RunViewEntryProps {
  readonly investigationId: string;
  readonly runId: string;
  readonly mask: boolean;
}

export type RunViewEntries = ReadonlyMap<RunViewEntryName, ComponentType<RunViewEntryProps>>;

export interface RunViewEntryRegistry {
  readonly view: ReadableStore<RunViewEntries>;
  /** Mounts a body in its tab; the tab is offered only while one is registered. Returns the function that takes it out again. */
  register(name: RunViewEntryName, body: ComponentType<RunViewEntryProps>): () => void;
}

export function createRunViewEntryRegistry(): RunViewEntryRegistry {
  const store = createStore<RunViewEntries>(new Map());
  return {
    view: readable(store),
    register(name, body) {
      store.setState(new Map(store.getState()).set(name, body));
      return () => {
        if (store.getState().get(name) !== body) return;
        const next = new Map(store.getState());
        next.delete(name);
        store.setState(next);
      };
    },
  };
}
