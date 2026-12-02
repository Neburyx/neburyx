import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import type { Investigation } from '@neburyx/contracts';
import { isSourceChanged, readOnlyOf, type InvestigationRecord } from '../state/investigation-state.js';

/** The record on screen with what the server says now about the investigation: its title, status, version and source state; a refused write is told only while the source stays changed. */
export function refreshedRecord(record: InvestigationRecord, investigation: Investigation): InvestigationRecord {
  const { writeRefused, ...rest } = record;
  return { ...rest, ...(writeRefused === true && isSourceChanged(investigation.sourceState) ? { writeRefused } : {}), title: investigation.title, status: investigation.status, readOnly: readOnlyOf(investigation.status, investigation.sourceState), sourceState: investigation.sourceState, version: investigation.version };
}

/** Reads the investigation again and puts its title, status and version in the record on screen; false when it could not be read or another investigation is shown now. */
export async function refreshRecord(client: ApiClient, state: ClientState, id: string): Promise<boolean> {
  const read = await client.getInvestigation(id);
  if (!read.ok) return false;
  const held = state.investigation.getState();
  if (held.id !== id || held.record === null) return false;
  const { investigation } = read.value;
  state.describeInvestigation(refreshedRecord(held.record, investigation));
  return true;
}
