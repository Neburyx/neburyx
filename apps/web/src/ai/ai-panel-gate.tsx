import { useEffect, type ReactNode } from 'react';
import { usePersonAiGateWhenProvided } from '../shell/shell-data.js';

/** Closes a panel of an AI feature for a person whose role may not use it, and mounts nothing of it that could send a request. */
export function AiPanelGate({ close, children }: { readonly close: () => void; readonly children: ReactNode }) {
  const gate = usePersonAiGateWhenProvided();
  useEffect(() => {
    if (gate === 'locked') close();
  }, [gate, close]);
  return gate === 'locked' || gate === 'pending' ? null : children;
}
