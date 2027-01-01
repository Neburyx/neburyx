import type { ApiFailure, ApiResult } from '../api/client.js';
import { boundedRead } from '../api/read-wait.js';
import { UNEXPECTED } from '../api/use-request.js';
import { messageOf } from '../lifecycle/status-flow.js';

export type TeamOutcome =
  | { readonly kind: 'saved' | 'elsewhere' | 'gone' | 'unknown' | 'access-changed' }
  /** The server stored nothing and says why: the same change can be offered again, or another one. */
  | { readonly kind: 'refused'; readonly text: string }
  | { readonly kind: 'no-access'; readonly failure: ApiFailure };

const NOT_STORED: ReadonlySet<ApiFailure['code']> = new Set<ApiFailure['code']>(['AUDIT_UNAVAILABLE', 'RATE_LIMITED', 'INVALID_REQUEST']);

/** Sends one change of a team and says what came of it. */
export async function sendTeamChange(send: (signal: AbortSignal) => Promise<ApiResult<unknown>>): Promise<TeamOutcome> {
  const result = await boundedRead(send).catch(() => UNEXPECTED);
  if (result.ok) return { kind: 'saved' };
  const { failure } = result;
  if (failure.code === 'ACCESS_DENIED' || failure.code === 'UNAUTHENTICATED') return { kind: 'no-access', failure };
  if (failure.code === 'NOT_FOUND') return { kind: 'gone' };
  if (failure.code === 'CONFLICT') {
    const reason = 'details' in failure ? failure.details?.reason : undefined;
    if (reason === 'read-access-changed') return { kind: 'access-changed' };
    if (reason === 'team-name-in-use' || reason === 'person-not-eligible') return { kind: 'refused', text: messageOf(failure) };
    return { kind: 'elsewhere' };
  }
  return NOT_STORED.has(failure.code) ? { kind: 'refused', text: messageOf(failure) } : { kind: 'unknown' };
}
