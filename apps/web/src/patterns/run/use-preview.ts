import { useCallback, useEffect, useState } from 'react';
import type { PatternDefinition, PatternPreview, PatternProblem } from '@neburyx/contracts';
import type { ApiClient, ApiFailure } from '../../api/client.js';
import { UNEXPECTED } from '../../api/use-request.js';
import type { Held } from '../../access/gate.js';
import { previewHeld } from '../../access/runs-held.js';
import { useDisplay } from '../../access/use-display.js';
import { useClientStateWhenProvided } from '../../state/context.js';

export type PreviewState =
  | { readonly kind: 'none' }
  | { readonly kind: 'loading' }
  /** The words are here and access is being checked before they are drawn. */
  | { readonly kind: 'checking' }
  | { readonly kind: 'ready'; readonly preview: PatternPreview }
  | { readonly kind: 'invalid'; readonly problems: readonly PatternProblem[] }
  | { readonly kind: 'failed'; readonly failure: ApiFailure }
  /** The words arrived and may not be drawn under the access the record gives now. */
  | { readonly kind: 'covered' };

type Answered = Exclude<PreviewState, { kind: 'ready' | 'covered' | 'checking' }> | { readonly kind: 'ready'; readonly held: Held<PatternPreview> };

export interface Preview {
  readonly state: PreviewState;
  readonly retry: () => void;
}

/**
 * Asks the server for the definition in plain words once the check has answered valid, so that an invalid definition is answered once, by the check. A preview belongs to the definition it was asked for: a change clears it at
 * once, a definition that is not valid has none, and an answer to an older ask, or to a source that has since changed, is never shown. The route reads no source, and the client writes no phrase of its own.
 */
export function usePatternPreview(client: ApiClient, sourceId: string, mask: boolean, definition: PatternDefinition | undefined, validFor: string | undefined): Preview {
  const clientState = useClientStateWhenProvided();
  const [state, setState] = useState<Answered>({ kind: 'none' });
  const [attempt, setAttempt] = useState(0);
  const key = definition === undefined ? undefined : JSON.stringify(definition);
  const valid = key !== undefined && validFor === key;

  useEffect(() => {
    if (definition === undefined || !valid) {
      setState({ kind: 'none' });
      return undefined;
    }
    setState({ kind: 'loading' });
    const controller = new AbortController();
    const send = async (): Promise<void> => {
      let result: Awaited<ReturnType<typeof previewHeld>>;
      try {
        result = await previewHeld({ state: clientState, client, sourceId, mask }, definition, controller.signal);
      } catch {
        result = UNEXPECTED;
      }
      if (controller.signal.aborted) return;
      if (!result.ok) setState(result.failure.code === 'ABORTED' ? { kind: 'none' } : { kind: 'failed', failure: result.failure });
      else setState(result.value.status === 'ok' ? { kind: 'ready', held: result.value.held } : { kind: 'invalid', problems: result.value.problems });
    };
    void send();
    return () => controller.abort();
  }, [client, sourceId, mask, key, valid, attempt]);

  const held = state.kind === 'ready' ? state.held : undefined;
  const shown = useDisplay(clientState, held);
  const askAgain = useCallback((): void => setAttempt((count) => count + 1), []);
  if (state.kind !== 'ready') return { state, retry: askAgain };
  if (shown.content !== undefined) return { state: { kind: 'ready', preview: shown.content }, retry: askAgain };
  return {
    state: { kind: shown.why === 'checking' ? 'checking' : 'covered' },
    // words that were dropped are asked for again; what could not be checked is judged again
    retry: shown.why === 'unchecked' ? shown.retry : askAgain,
  };
}
