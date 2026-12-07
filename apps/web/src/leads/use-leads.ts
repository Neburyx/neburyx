import { useEffect, useReducer, useState } from 'react';
import type { ApiClient } from '../api/client.js';
import { useApiClient } from '../api/client-context.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { readLeads, type LeadsAnswer, type LeadsTarget } from './leads-read.js';

type LeadsState = { readonly kind: 'loading' } | LeadsAnswer;

export interface Leads {
  readonly state: LeadsState;
  /** Asks the route and reads the display again, from nothing. */
  readonly retry: () => void;
}

const inFlight = new WeakMap<ApiClient, Map<string, Promise<LeadsAnswer>>>();

/** One request at a time for the same run under the same mask: a second display while the first is out waits for it, and a display after it settles asks again. */
function sharedRead(client: ApiClient, request: LeadsTarget): Promise<LeadsAnswer> {
  const held = inFlight.get(client) ?? new Map<string, Promise<LeadsAnswer>>();
  inFlight.set(client, held);
  const key = JSON.stringify([request.investigationId, request.runId, request.sourceId, request.mask]);
  const out = held.get(key);
  if (out !== undefined) return out;
  const read = readLeads(client, request).finally(() => held.delete(key));
  held.set(key, read);
  return read;
}

/**
 * The leads of an ended run as the viewer may see them now: the result route is asked on every display (it re-authorizes each time) and the display of what it cites is read under the viewer's mask. Nothing is kept:
 * a change of mask clears what is shown and reads again, a read made under another mask is dropped, and a response that arrives after the view is gone is dropped.
 */
export function useLeads({ investigationId, runId, mask }: { readonly investigationId: string; readonly runId: string; readonly mask: boolean }): Leads {
  const client = useApiClient();
  const sourceId = useStoreSelector(useClientState().investigation, (investigation) => investigation.sourceId);
  const [attempt, retry] = useReducer((count: number) => count + 1, 0);
  const [state, setState] = useState<LeadsState>({ kind: 'loading' });

  useEffect(() => {
    setState({ kind: 'loading' });
    if (sourceId === null) {
      setState({ kind: 'could-not-read' });
      return;
    }
    let current = true;
    void sharedRead(client, { investigationId, runId, sourceId, mask }).then((answer) => {
      if (!current || (answer.kind === 'ready' && answer.mask !== mask)) return;
      setState(answer);
    });
    return () => {
      current = false;
    };
  }, [client, investigationId, runId, sourceId, mask, attempt]);

  return { state, retry };
}
