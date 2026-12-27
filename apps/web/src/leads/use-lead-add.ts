import { useCallback, useEffect, useRef, useState } from 'react';
import type { Made } from '../access/held-made.js';
import { useApiClient } from '../api/client-context.js';
import { addResultToGraph } from '../patterns/add-to-graph.js';
import { addedText } from '../patterns/copy.js';
import { usePrincipalIdWhenProvided } from '../shell/shell-data.js';
import { useClientState } from '../state/context.js';
import { StateError } from '../state/errors.js';
import { readOnlyOf } from '../state/investigation-state.js';
import { useExpandStoreWhenProvided } from '../workspace/expand-context.js';
import { NO_MESSAGE, type LiveMessage } from './live-status.js';
import { readCited } from './leads-read.js';

/** Where one add stands: working, refused by a failed read, dropped because the investigation, its source or the mask changed while it worked, or done. */
export type AddState = 'adding' | 'failed' | 'dropped' | 'added';

export interface LeadAdd {
  readonly states: ReadonlyMap<string, AddState>;
  /** What the last add did, in the product's words for an add, for assistive technology. */
  readonly announcement: LiveMessage;
  /** Reads the cited references and merges them into the loaded graph, once per id while it works. `made` is what the result that cites them was made under. */
  readonly add: (id: string, keys: readonly string[], made: Made | undefined) => void;
}

/**
 * Adds what a lead, a range or one element cites: the references are read through the gate under the session's mask, every chunk or nothing, and merged in one step only into the investigation, source and mask
 * the press was made under. Nothing is written by this hook: the merge is saved by the product's autosave like any other add.
 */
export function useLeadAdd({ investigationId, runId }: { readonly investigationId: string; readonly runId: string }): LeadAdd {
  const client = useApiClient();
  const state = useClientState();
  const principalId = usePrincipalIdWhenProvided();
  const expansions = useExpandStoreWhenProvided();
  const [states, setStates] = useState<ReadonlyMap<string, AddState>>(new Map());
  const [announcement, setAnnouncement] = useState<LiveMessage>(NO_MESSAGE);
  const working = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const set = useCallback((id: string, next: AddState) => {
    if (mounted.current) setStates((current) => new Map(current).set(id, next));
  }, []);

  const add = useCallback(
    (id: string, keys: readonly string[], made: Made | undefined) => {
      if (working.current.has(id)) return;
      const before = state.investigation.getState();
      const mask = state.mask.getState();
      const { sourceId } = before;
      if (before.record !== null && readOnlyOf(before.record.status, before.record.sourceState)) return;
      if (sourceId === null || before.id !== investigationId || principalId === undefined) {
        set(id, 'failed');
        return;
      }
      working.current.add(id);
      set(id, 'adding');
      const finish = (next: AddState, text?: string): void => {
        working.current.delete(id);
        set(id, next);
        if (text !== undefined && mounted.current) setAnnouncement((current) => ({ text, serial: current.serial + 1 }));
      };
      void readCited(state, client, { investigationId, runId, sourceId, mask, ...(made === undefined ? {} : { made }) }, keys).then(
        (read) => {
          const now = state.investigation.getState();
          const changed =
            now.opened !== before.opened ||
            now.id !== before.id ||
            now.sourceId !== sourceId ||
            state.mask.getState() !== mask ||
            (now.record !== null && readOnlyOf(now.record.status, now.record.sourceState));
          if (changed) return finish('dropped');
          if (read === undefined) return finish('failed');
          try {
            const outcome = addResultToGraph(state, { ...read, keyPart: 'lead' }, { sourceId, principalId, mask, expansions });
            finish('added', addedText(outcome, { quality: 'exact', value: read.nodes.length + read.edges.length, scope: 'none' }));
          } catch (error) {
            finish(error instanceof StateError && error.code === 'MASK_CHANGED' ? 'dropped' : 'failed');
          }
        },
        () => finish('failed'),
      );
    },
    [client, state, investigationId, runId, principalId, expansions, set],
  );

  return { states, announcement, add };
}
