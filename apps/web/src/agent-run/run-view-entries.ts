import type { ComponentType } from 'react';
import { createStore, readable, type ReadableStore } from '../state/store.js';

/** The tabs of an ended run whose body another part of the app builds: the leads and the checked list. */
export type RunViewEntryName = 'leads' | 'checked-list';

/** What a body is handed: the run, and the mask the viewer reads under now, which every value it shows follows; never the mask the run was bound to. */
export interface RunViewEntryProps {
  readonly investigationId: string;
  readonly runId: string;
  readonly mask: boolean;
  /** The tabs the ended run offers now. */
  readonly offered?: readonly RunViewEntryName[];
  /** Opens another offered tab. */
  readonly open?: (name: RunViewEntryName) => void;
}

export type RunViewEntries = ReadonlyMap<RunViewEntryName, ComponentType<RunViewEntryProps>>;

/** The note a body puts in the panel's foot, in place of the panel's own, while its tab is shown. */
export type RunViewFeet = ReadonlyMap<RunViewEntryName, ComponentType<RunViewEntryProps>>;

export interface RunViewEntryRegistry {
  readonly view: ReadableStore<RunViewEntries>;
  readonly feet: ReadableStore<RunViewFeet>;
  /** Mounts a body in its tab, and its note in the foot where it has one; the tab is offered only while one is registered. Returns the function that takes it out again. */
  register(name: RunViewEntryName, body: ComponentType<RunViewEntryProps>, foot?: ComponentType<RunViewEntryProps>): () => void;
}

export function createRunViewEntryRegistry(): RunViewEntryRegistry {
  const store = createStore<RunViewEntries>(new Map());
  const feet = createStore<RunViewFeet>(new Map());
  return {
    view: readable(store),
    feet: readable(feet),
    register(name, body, foot) {
      const nextFeet = new Map(feet.getState());
      if (foot === undefined) nextFeet.delete(name);
      else nextFeet.set(name, foot);
      feet.setState(nextFeet);
      store.setState(new Map(store.getState()).set(name, body));
      return () => {
        if (store.getState().get(name) !== body) return;
        const next = new Map(store.getState());
        next.delete(name);
        store.setState(next);
        const left = new Map(feet.getState());
        left.delete(name);
        feet.setState(left);
      };
    },
  };
}
