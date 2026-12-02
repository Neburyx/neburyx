import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import type { Investigation } from '@neburyx/contracts';
import { isSourceChanged, readOnlyOf, type InvestigationRecord } from '../state/investigation-state.js';

/** The record on screen with what the server says now about the investigation: its title, status, version and source state; a refused write is told only while the source stays changed. */
export function refreshedRecord(record: InvestigationRecord, investigation: Investigation): InvestigationRecord {
  const { writeRefused, ...rest } = record;
  return { ...rest, ...(writeRefused === true && isSourceChanged(investigation.sourceState) ? { writeRefused } : {}), title: investigation.title, status: investigation.status, readOnly: readOnlyOf(investigation.status, investigation.sourceState), sourceState: investigation.sourceState, version: investigation.version };
}

const generations = new WeakMap<ClientState, number>();

/** Makes every read of the record that is under way give its answer up: what it observed is older than what the caller has just learned, as when a refused write has told that the source changed. */
export function supersedeReads(state: ClientState): void {
  generations.set(state, (generations.get(state) ?? 0) + 1);
}

/**
 * Reads the investigation again and puts its title, status and version in the record on screen; false when it could not be read, another investigation is shown now, the investigation was opened again since the read began (it is not the one asked about, even with the same ID and version), or the reads under way were superseded.
 */
export async function refreshRecord(client: ApiClient, state: ClientState, id: string): Promise<boolean> {
  const { opened } = state.investigation.getState();
  const generation = generations.get(state) ?? 0;
  const read = await client.getInvestigation(id);
  if (!read.ok) return false;
  const held = state.investigation.getState();
  if (held.id !== id || held.record === null || held.opened !== opened || (generations.get(state) ?? 0) !== generation) return false;
  const { investigation } = read.value;
  state.describeInvestigation(refreshedRecord(held.record, investigation));
  return true;
}
