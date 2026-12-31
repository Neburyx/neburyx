import { useCallback, useLayoutEffect } from 'react';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { answeredData, retainedFailure, useShellData } from '../shell/shell-data.js';
import { STATUS_COPY } from './status-copy.js';

/**
 * How many open invites of one account a change will end, read as its dialog opens. `always` names the number when it is none too,
 * for an account whose role is the one that issues invites.
 */
export function LeftInvites({ userId, own, always }: { readonly userId: string; readonly own: boolean; readonly always: boolean }) {
  const client = useApiClient();
  const { refuseAdminRead } = useShellData();
  const load = useCallback((signal: AbortSignal) => boundedRead((bounded) => client.getAdminInvites(undefined, bounded, userId), signal), [client, userId]);
  const { state } = useRequest(load);
  const failure = retainedFailure(state);
  useLayoutEffect(() => {
    if (failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED') refuseAdminRead?.(failure);
  }, [failure, refuseAdminRead]);
  const count = answeredData(state)?.open.value;
  if (failure !== undefined) return <p>{STATUS_COPY.invites.unread(own)}</p>;
  if (count === undefined || (count === 0 && !always)) return null;
  return <p>{STATUS_COPY.invites.count(count, own)}</p>;
}
