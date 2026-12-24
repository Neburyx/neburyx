import { useEffect, type ReactNode } from 'react';
import { usePersonAiGateWhenProvided } from '../shell/shell-data.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { useOversightShown } from '../workspace/oversight-lock.js';

const NO_INVESTIGATION = { getState: () => undefined, subscribe: () => () => undefined };

/**
 * Mounts a panel of an AI feature only for a person known to be allowed it, so nothing of it can send a request; it closes the panel of one who is not allowed, and every panel over another
 * person's investigation. Nothing is drawn while the server is asked about the investigation, and what the panel held is there again once it answers.
 */
export function AiPanelGate({ close, children }: { readonly close: () => void; readonly children: ReactNode }) {
  const gate = usePersonAiGateWhenProvided();
  const state = useClientStateWhenProvided();
  const concealed = useStoreSelector(state?.investigation ?? NO_INVESTIGATION, (held) => held?.concealed !== undefined);
  const oversight = useOversightShown();
  useEffect(() => {
    if (gate === 'locked' || oversight) close();
  }, [gate, oversight, close]);
  return gate === undefined && !concealed && !oversight ? children : null;
}
