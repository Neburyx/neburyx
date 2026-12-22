import { useEffect, type ReactNode } from 'react';
import { usePersonAiGateWhenProvided } from '../shell/shell-data.js';

/** Mounts a panel of an AI feature only for a person known to be allowed it, so nothing of it can send a request; it closes the panel of one who is not allowed. */
export function AiPanelGate({ close, children }: { readonly close: () => void; readonly children: ReactNode }) {
  const gate = usePersonAiGateWhenProvided();
  useEffect(() => {
    if (gate === 'locked') close();
  }, [gate, close]);
  return gate === undefined ? children : null;
}
