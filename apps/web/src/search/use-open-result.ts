import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { GraphNode } from '@neburyx/contracts';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { openEntity } from '../investigations/open-flow.js';
import { isViewOnly } from '../shell/person.js';
import { answeredData, useShellData } from '../shell/shell-data.js';
import { exploreAddressOf } from '../shell/navigation.js';
import { useClientState, useMaskSettings } from '../state/context.js';

type OpenRefusal = { readonly kind: 'failure'; readonly failure: ApiFailure };

export interface OpenResult {
  readonly open: (node: GraphNode) => void;
  /** True while an open is in progress: a press then does nothing. */
  readonly busy: boolean;
  readonly refusal: OpenRefusal | undefined;
}

/**
 * Opens a hit as an investigation of the source it names and shows it in Explore. One open at a time: a second press makes no second call. An open that completes after
 * the person left the page, or after the mask changed, shows and navigates nowhere.
 */
export function useOpenResult(client: ApiClient, principalId: string): OpenResult {
  const state = useClientState();
  const settings = useMaskSettings();
  const viewOnly = isViewOnly(answeredData(useShellData().me));
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<OpenRefusal | undefined>(undefined);
  const attempt = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => attempt.current?.abort(), [settings]);

  const open = useCallback(
    (node: GraphNode): void => {
      if (attempt.current !== undefined && !attempt.current.signal.aborted) return;
      const controller = new AbortController();
      attempt.current = controller;
      setBusy(true);
      setRefusal(undefined);
      const request = { sourceId: node.ref.sourceId, entity: node.ref };
      void openEntity(client, state, request, { principalId, viewOnly }, controller.signal)
        .then((outcome) => {
          if (controller.signal.aborted) return;
          if (outcome.kind === 'held') return;
          if (outcome.kind === 'shown') navigate(exploreAddressOf(outcome.id), { state: { resumed: outcome.created === false } });
          else setRefusal({ kind: 'failure', failure: outcome.failure });
        })
        .finally(() => {
          if (attempt.current !== controller) return;
          attempt.current = undefined;
          setBusy(false);
        });
    },
    [client, state, principalId, settings, viewOnly, navigate],
  );

  return { open, busy, refusal };
}
