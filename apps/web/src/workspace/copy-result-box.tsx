import { useLayoutEffect, useRef } from 'react';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { copyResultStore, copyStatusText, type CopyResult, type CopyStatus } from './copy-selection-ids.js';
import { keepBarClear } from './selection-bar-keep-clear.js';

const TONES: Readonly<Record<CopyStatus['kind'], 'success' | 'neutral' | 'refused'>> = { copied: 'success', nothing: 'neutral', failed: 'refused' };

/** The result of the last copy of IDs, while the selection it was asked for still stands. */
export function useCopyResult(): CopyResult | undefined {
  const state = useClientState();
  const selection = useStoreSelector(state.presentation.view, (current) => current.selection);
  const result = useStoreSelector(copyResultStore(state), (held) => held.result);
  return result?.selection === selection ? result : undefined;
}

/** A refusal, said as an alert the moment it appears. Every other result is said by the canvas's polite status, which stands all the time. */
export function CopyRefusalAlert({ result }: { readonly result: CopyResult | undefined }) {
  if (result?.status.kind !== 'failed') return null;
  // a new element for each refusal, so that the same words are heard again
  return (
    <p key={result.serial} role="alert" className="visually-hidden copy-announcement">
      {copyStatusText(result.status)}
    </p>
  );
}

/** The box a sighted person reads; its words are announced apart, so it is hidden from assistive technology. It takes no focus. */
export function CopyResultBox({ result }: { readonly result: CopyResult }) {
  return (
    <div className="copy-result" data-tone={TONES[result.status.kind]} aria-hidden="true">
      {copyStatusText(result.status)}
    </div>
  );
}

/** The box with no selection bar to hang under: where the bar would stand, and clear of the same things. */
export function CopyResultAlone({ result }: { readonly result: CopyResult }) {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (place.current === null ? undefined : keepBarClear(place.current)), [result.serial]);
  return (
    <div ref={place} className="copy-result-alone">
      <CopyResultBox result={result} />
    </div>
  );
}
