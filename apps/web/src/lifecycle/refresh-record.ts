import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import type { Investigation } from '@neburyx/contracts';
import { isSourceChanged, readOnlyOf, type InvestigationRecord } from '../state/investigation-state.js';

/** The record on screen with what the server says now about the investigation: its title, status, version and source state; a refused write is told only while the source stays changed. */
export function refreshedRecord(record: InvestigationRecord, investigation: Investigation): InvestigationRecord {
  const { writeRefused, ...rest } = record;
  return { ...rest, ...(writeRefused === true && isSourceChanged(investigation.sourceState) ? { writeRefused } : {}), title: investigation.title, status: investigation.status, readOnly: readOnlyOf(investigation.status, investigation.sourceState), sourceState: investigation.sourceState, version: investigation.version };
}

/**
 * Reads the investigation again and puts its title, status and version in the record on screen; false when it could not be read, another investigation is shown now, or the answer is out of date: the record on screen has a newer version than when the read began (a status change or rename answered meanwhile), or `current` says the caller's own draft session is no longer the one held (the investigation was opened again).
 */
export async function refreshRecord(client: ApiClient, state: ClientState, id: string, current?: () => boolean): Promise<boolean> {
  const began = state.investigation.getState();
  const version = began.id === id ? began.record?.version : undefined;
  const read = await client.getInvestigation(id);
  if (!read.ok) return false;
  const held = state.investigation.getState();
  if (held.id !== id || held.record === null) return false;
  if (held.record.version !== version && version !== undefined) return false;
  if (current !== undefined && !current()) return false;
  const { investigation } = read.value;
  state.describeInvestigation(refreshedRecord(held.record, investigation));
  return true;
}
