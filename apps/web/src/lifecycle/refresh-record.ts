import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import type { Investigation } from '@neburyx/contracts';
import { isSourceChanged, readOnlyOf, type InvestigationRecord } from '../state/investigation-state.js';

/** The record on screen with what the server says now about the investigation: its title, status, version and source state; a refused write is told only while the source stays changed. */
export function refreshedRecord(record: InvestigationRecord, investigation: Investigation): InvestigationRecord {
  const { writeRefused, ...rest } = record;
  return { ...rest, ...(writeRefused === true && isSourceChanged(investigation.sourceState) ? { writeRefused } : {}), title: investigation.title, status: investigation.status, readOnly: readOnlyOf(investigation.status, investigation.sourceState), sourceState: investigation.sourceState, version: investigation.version };
}

const started = new WeakMap<ClientState, number>();
const applied = new WeakMap<ClientState, number>();

/**
 * Reads the investigation again and puts its title, status and version in the record on screen; false when it could not be read, another investigation is shown now, or the answer is out of date: the investigation was opened again since the read began (it is not the one asked about, even with the same ID and version), the record on screen has a newer version than when the read began (a status change or rename answered meanwhile), or a read that began later has already been applied (the latest read wins, whatever order the answers come in).
 */
export async function refreshRecord(client: ApiClient, state: ClientState, id: string): Promise<boolean> {
  const began = state.investigation.getState();
  const version = began.id === id ? began.record?.version : undefined;
  const turn = (started.get(state) ?? 0) + 1;
  started.set(state, turn);
  const read = await client.getInvestigation(id);
  if (!read.ok) return false;
  const held = state.investigation.getState();
  if (held.id !== id || held.record === null || held.opened !== began.opened) return false;
  if (held.record.version !== version && version !== undefined) return false;
  if (turn < (applied.get(state) ?? 0)) return false;
  applied.set(state, turn);
  const { investigation } = read.value;
  state.describeInvestigation(refreshedRecord(held.record, investigation));
  return true;
}
