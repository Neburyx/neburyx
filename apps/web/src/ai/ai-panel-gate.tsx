import { useEffect, type ReactNode } from 'react';
import { usePersonAiGateWhenProvided } from '../shell/shell-data.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';

const NO_INVESTIGATION = { getState: () => undefined, subscribe: () => () => undefined };

/**
 * Mounts a panel of an AI feature only for a person known to be allowed it, so nothing of it can send a request; it closes the panel of one who is not allowed. Nothing is drawn while the server
 * is asked about the investigation, and what the panel held is there again once it answers.
 */
export function AiPanelGate({ close, children }: { readonly close: () => void; readonly children: ReactNode }) {
  const gate = usePersonAiGateWhenProvided();
  const state = useClientStateWhenProvided();
  const concealed = useStoreSelector(state?.investigation ?? NO_INVESTIGATION, (held) => held?.concealed !== undefined);
  useEffect(() => {
    if (gate === 'locked') close();
  }, [gate, close]);
  return gate === undefined && !concealed ? children : null;
}
