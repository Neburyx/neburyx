import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import type { Investigation } from '@neburyx/contracts';
import { isSourceChanged, readOnlyOf, type InvestigationRecord } from '../state/investigation-state.js';

/**
 * What an observation of the record came to:
 * - `applied`: some or all of what it saw is now on screen;
 * - `overtaken`: nothing changed, because a request sent later has already put at least as fresh a record on screen, so a caller whose own request was to learn the record has what it asked for;
 * - `superseded`: nothing changed, because the investigation shown is not the one (or not the opening) it was asked about, so the caller leaves its own state alone;
 * - `failed`: the server could not be reached.
 */
export type Observed = 'applied' | 'overtaken' | 'superseded' | 'failed';

/** What a server answer tells of the record: always the title and version, and the status and source state when the answer carries them. */
export type Observation = Pick<Investigation, 'title' | 'version'> & Partial<Pick<Investigation, 'status' | 'sourceState'>>;

/** The place of a request in the order requests were sent for a client state, and the opening of the investigation it was sent for. */
export interface Ticket {
  readonly turn: number;
  readonly opened: number;
}

interface Stamps {
  turns: number;
  opened: number;
  /** The turn of the observation whose title, status and version are on screen. */
  fields: number;
  /** The turn of the observation whose source state is on screen. */
  source: number;
}

const stamps = new WeakMap<ClientState, Stamps>();

function stampsOf(state: ClientState): Stamps {
  const { opened } = state.investigation.getState();
  let held = stamps.get(state);
  if (held === undefined) {
    held = { turns: 0, opened, fields: 0, source: 0 };
    stamps.set(state, held);
  }
  // another opening starts from nothing: what was observed of the one before says nothing of this one
  if (held.opened !== opened) {
    held.opened = opened;
    held.fields = 0;
    held.source = 0;
  }
  return held;
}

/** Takes the next place in the order, before a request about the investigation shown is sent. */
export function begin(state: ClientState): Ticket {
  const held = stampsOf(state);
  held.turns += 1;
  return { turn: held.turns, opened: held.opened };
}

/**
 * Notes that something learned now is newer than every request sent before this moment: a refused write that told the source changed, or that the investigation is closed. Reads that began earlier cannot undo it.
 */
export function noteRefusal(state: ClientState, learned: { readonly source?: true; readonly fields?: true }): void {
  const held = stampsOf(state);
  held.turns += 1;
  if (learned.source === true) held.source = held.turns;
  if (learned.fields === true) held.fields = held.turns;
}

/**
 * Puts what the server said of the investigation in the record on screen, field by field by how fresh it is:
 * - the title, status and version never go back to an older version; at the same version the request sent later wins;
 * - the source state is taken from the request sent later, whichever answers first;
 * - a refused write is told only while the source stays changed, and stays told when the answer says nothing newer of the source.
 * Nothing is taken when the record is not that of the opening the request was sent for.
 */
export function observe(state: ClientState, ticket: Ticket, id: string, investigation: Observation): Observed {
  const held = state.investigation.getState();
  if (held.id !== id || held.record === null || held.opened !== ticket.opened) return 'superseded';
  const seen = stampsOf(state);
  const { record } = held;
  const fields = investigation.version > record.version || (investigation.version === record.version && ticket.turn >= seen.fields);
  const source = investigation.sourceState !== undefined && ticket.turn >= seen.source;
  if (!fields && !source) return 'overtaken';
  if (fields) seen.fields = Math.max(seen.fields, ticket.turn);
  if (source) seen.source = ticket.turn;
  const status = fields ? (investigation.status ?? record.status) : record.status;
  const sourceState = source ? investigation.sourceState : record.sourceState;
  const { writeRefused, ...rest } = record;
  // a refused write is told until a request sent later says the source is as it was: an answer that says nothing newer of the source leaves it
  const refused = writeRefused === true && (source ? isSourceChanged(sourceState) : true);
  const next: InvestigationRecord = {
    ...rest,
    ...(refused ? { writeRefused: true } : {}),
    ...(fields ? { title: investigation.title, version: investigation.version } : {}),
    status,
    readOnly: readOnlyOf(status, sourceState) || refused || record.viewOnly === true,
    ...(sourceState === undefined ? {} : { sourceState }),
  };
  state.describeInvestigation(next);
  return 'applied';
}

/** Reads the investigation again and observes it; see `observe` for what is taken. */
export async function refreshRecord(client: ApiClient, state: ClientState, id: string): Promise<Observed> {
  const ticket = begin(state);
  const read = await client.getInvestigation(id);
  if (!read.ok) return 'failed';
  return observe(state, ticket, id, read.value.investigation);
}
