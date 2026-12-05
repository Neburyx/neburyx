import type { AuditEvent } from '@neburyx/contracts';
import { AUDIT_WRITE_TIMEOUT_BOUNDS } from '../audit/settings.js';
import { MAX_TIMEOUT_MS } from '../lookup/limits.js';

/** How long after its first event a send is still in flight: the destination timeout ceiling and the audit write timeout ceiling both have to pass. */
const UNCONFIRMED_AFTER_MS = MAX_TIMEOUT_MS + AUDIT_WRITE_TIMEOUT_BOUNDS.max;

export type SendState = 'complete' | 'in-flight' | 'unconfirmed';

/**
 * Pairs the lookup events of an audit log by send identifier. A send with both its events is complete; one with only the first is in flight until the timeout ceiling plus the audit write
 * timeout has passed since the first, and unconfirmed after, which is also what a crash after the request left reads as. The events are read as the audit log holds them, `at` being their time.
 */
export function sendStates(events: readonly { readonly at: number; readonly event: AuditEvent }[], nowMs: number): ReadonlyMap<string, SendState> {
  const first = new Map<string, number>();
  const second = new Set<string>();
  for (const { at, event } of events) {
    const { detail } = event;
    const lookup = detail !== undefined && 'lookup' in detail ? detail.lookup : undefined;
    if (lookup === undefined) continue;
    if (lookup.phase === 'send') first.set(lookup.sendId, at);
    else if (lookup.phase === 'outcome') second.add(lookup.sendId);
  }
  return new Map([...first].map(([sendId, at]) => [sendId, second.has(sendId) ? 'complete' : nowMs - at > UNCONFIRMED_AFTER_MS ? 'unconfirmed' : 'in-flight'] as const));
}
