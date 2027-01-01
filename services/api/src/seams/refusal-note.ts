import { recordsGroups, type GroupedAuditSink } from '@neburyx/contracts';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { AuditEvent, AuditSink } from './seams.js';

/** What a `denied` event names, apart from who, on which source and when: what a repeat of the answer needs to write it again. It holds no value, as no event does. */
export type DeniedEvent = Pick<AuditEvent, 'action' | 'investigationId' | 'resourceType' | 'resourceRef' | 'detail'>;

/** The last `denied` event of the request handed to a sink while the work of one answer ran; absent when there was none. */
export interface RefusalNote {
  /** The trace of the request. Work the answer only started, such as a run, writes under a trace of its own, and its events are not the answer's. */
  readonly traceId: string;
  denied?: DeniedEvent;
}

const notes = new AsyncLocalStorage<RefusalNote>();

export function withRefusalNote<T>(note: RefusalNote, work: () => Promise<T>): Promise<T> {
  return notes.run(note, work);
}

/** `sink`, which also tells the answer being made, if there is one, of a `denied` event it is handed. */
export function notingRefusals(sink: AuditSink): AuditSink {
  const record: AuditSink['record'] = (...args) => {
    const note = notes.getStore();
    const [event] = args;
    if (note !== undefined && event.result === 'denied' && event.traceId === note.traceId) {
      const { action, investigationId, resourceType, resourceRef, detail } = event;
      note.denied = { action, ...(investigationId === undefined ? {} : { investigationId }), ...(resourceType === undefined ? {} : { resourceType }), ...(resourceRef === undefined ? {} : { resourceRef }), ...(detail === undefined ? {} : { detail }) };
    }
    return sink.record(...args);
  };
  const noting: AuditSink = sink.failed === undefined ? { record } : { record, failed: (event) => sink.failed?.(event) };
  // a group holds the events of a change that was allowed, so there is no refusal in it to note
  if (!recordsGroups(sink)) return noting;
  const grouped: GroupedAuditSink = { ...noting, recordAll: (events, options) => sink.recordAll(events, options) };
  return grouped;
}
