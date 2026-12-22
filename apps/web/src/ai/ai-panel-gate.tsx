import { useEffect, type ReactNode } from 'react';
import { useAiAvailabilityWhenProvided, type AiFeature } from '../shell/shell-data.js';

/** Closes the panel of an AI feature for a person whose role may not use it, and mounts nothing of it that could send a request. */
export function AiPanelGate({ feature, close, children }: { readonly feature: AiFeature; readonly close: () => void; readonly children: ReactNode }) {
  const availability = useAiAvailabilityWhenProvided(feature);
  const locked = availability === 'locked';
  useEffect(() => {
    if (locked) close();
  }, [locked, close]);
  return locked || availability === 'pending' ? null : children;
}
