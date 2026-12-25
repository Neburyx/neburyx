import { isAuditDetailOf, type AuditEvent, type AuditSink, type AuditWriteOptions } from './audit.js';

/**
 * A sink that takes only what an event store takes, for the stand-in writers of tests, which would otherwise take an event every store refuses. A writer that swallows the rejection, as the queue
 * does, still fails no test by itself: the event is only missing from what the stand-in kept.
 */
export function checkedAuditSink<Sink extends AuditSink>(sink: Sink): Sink {
  return {
    ...sink,
    record: async (event: AuditEvent, options?: AuditWriteOptions) => {
      if (event.detail !== undefined && !isAuditDetailOf(event.action, event.detail)) throw new Error(`the detail of ${event.action} is not one an event store takes`);
      await (options === undefined ? sink.record(event) : sink.record(event, options));
    },
  };
}
