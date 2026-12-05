import { useCallback, useMemo } from 'react';
import { withoutReadsWhileSourceChanged } from '../api/changed-source-guard.js';
import { useClientState } from '../state/context.js';
import { useApiClient } from '../api/client-context.js';
import { UNEXPECTED, useRequest, type RequestControls } from '../api/use-request.js';
import { boundedRead } from '../api/read-wait.js';
import type { ScreeningResponse } from '@neburyx/contracts';

/** Reads one screening result for the person who has the panel open, with the session's masking; read again whenever the ID, the investigation or the masking changes, so a stored result is never shown past a change of masking. */
export function useScreening(investigationId: string | null, screeningId: string, mask: boolean): RequestControls<ScreeningResponse> {
  const state = useClientState();
  const open = useApiClient();
  const client = useMemo(() => withoutReadsWhileSourceChanged(open, state), [open, state]);
  const load = useCallback(
    (signal: AbortSignal) => (investigationId === null ? Promise.resolve(UNEXPECTED) : boundedRead((own) => client.readScreening(investigationId, screeningId, mask, own), signal)),
    [client, investigationId, screeningId, mask],
  );
  return useRequest(load);
}
