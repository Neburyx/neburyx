/**
 * The answers that hand out what an earlier read of a source left in the application's own store, with no read of the source in the request. Each carries the one decision made for it: `exempt` (the answer is sent with no event of its own,
 * because the read that made the figures was audited when it ran) or `delivery-event` (the answer is sent only after an event of the delivery is stored, as a read's is). The list is the one place the decision is made: moving an
 * entry from one to the other is the whole change, and docs/audit-events.md names each entry.
 */
export type PersistedPayloadDisposition = 'exempt' | 'delivery-event';

export interface PersistedPayload {
  readonly id: 'sources.stored-check';
  readonly route: string;
  /** What of the source the answer holds, as a person would name it. */
  readonly fields: readonly string[];
  readonly disposition: PersistedPayloadDisposition;
}

export const PERSISTED_PAYLOADS: readonly PersistedPayload[] = [
  { id: 'sources.stored-check', route: 'GET /v1/sources', fields: ['server version', 'privilege verdict', 'degree warnings'], disposition: 'exempt' },
];

export function dispositionOf(list: readonly PersistedPayload[], id: PersistedPayload['id']): PersistedPayloadDisposition {
  return list.find((entry) => entry.id === id)?.disposition ?? 'delivery-event';
}
