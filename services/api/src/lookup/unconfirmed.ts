import type { AuditEvent } from '@neburyx/contracts';

/** How long after its first event a send is still in flight: the destination timeout ceiling (30 s) and the audit write timeout (10 s by default) both have to pass. */
const UNCONFIRMED_AFTER_MS = 30_000 + 10_000;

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
