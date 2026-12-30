/**
 * The answers that hand out what an earlier read of a source left in the application's own store, with no read of the source in the request. Each carries the one decision made for it: `exempt` (the answer is sent with no event of its own,
 * because the read that made the figures was audited when it ran) or `delivery-event` (the answer is sent only after an event of the delivery is stored, as a read's is). The list is the one place the decision is made: moving an
 * entry from one to the other is the whole change, and docs/audit-events.md names each entry.
 */
export type PersistedPayloadDisposition = 'exempt' | 'delivery-event';

export interface PersistedPayload {
  readonly id: 'admin-sources.stored-check' | 'sources.stored-check' | 'investigations.snapshot' | 'investigations.list' | 'investigations.restore' | 'exports.metadata';
  readonly route: string;
  /** What of the source the answer holds, as a person would name it. */
  readonly fields: readonly string[];
  readonly disposition: PersistedPayloadDisposition;
  /** Why the entry has the disposition it has. */
  readonly reason: string;
}

export const PERSISTED_PAYLOADS: readonly PersistedPayload[] = [
  { id: 'admin-sources.stored-check', route: 'GET /v1/admin/sources', fields: ['check state', 'privilege verdict'], disposition: 'delivery-event', reason: 'the Administrator sees saved source health and privilege facts in the console' },
  { id: 'sources.stored-check', route: 'GET /v1/sources', fields: ['server version', 'privilege verdict', 'degree warnings'], disposition: 'exempt', reason: 'the figures were read, and recorded, when the check ran' },
  { id: 'investigations.snapshot', route: 'GET /v1/investigations/{id}', fields: ['references of the stored elements', 'counts of the entities and relationships loaded'], disposition: 'delivery-event', reason: 'who saw a saved investigation has no read of a source to say it, so the open is recorded itself' },
  { id: 'investigations.list', route: 'GET /v1/investigations', fields: ['counts of the entities and relationships loaded'], disposition: 'exempt', reason: 'counts of reads that were recorded when they ran' },
  { id: 'investigations.restore', route: 'POST /v1/investigations/{id}/restore', fields: ['references of the stored elements', 'counts of the entities and relationships loaded'], disposition: 'exempt', reason: 'references and counts only, as the investigation holds them; the restore writes its own event' },
  { id: 'exports.metadata', route: 'GET /v1/exports/{id}', fields: ['file name', 'size', 'counts of the entities and relationships it holds', 'masked field count'], disposition: 'exempt', reason: 'nothing of what the file holds; a download is recorded' },
];

export function dispositionOf(list: readonly PersistedPayload[], id: PersistedPayload['id']): PersistedPayloadDisposition {
  return list.find((entry) => entry.id === id)?.disposition ?? 'delivery-event';
}
