import { auditDetailSchema, type AuditEvent, type AuditSink } from '@neburyx/contracts';

export interface StdoutSinkOptions {
  /** Writes text to standard output and calls back with the failure, if any. */
  readonly write?: (text: string, done: (error?: Error | null) => void) => void;
  readonly clock?: () => Date;
  /** Where the lines go when `write` is not given: standard output. */
  readonly stream?: NodeJS.WritableStream;
}

/** One line of JSON for each event, for a log shipper or a SIEM: the fields of the event and the time it was written, and nothing else. A detail outside the known shapes is refused, as the store refuses it. */
export function createStdoutSink(options: StdoutSinkOptions = {}): AuditSink {
  const stream = options.stream ?? process.stdout;
  // a log shipper that closes its pipe is a failed copy, counted by the queue, and never an error that stops the process
  if (options.write === undefined) stream.on('error', () => undefined);
  const write = options.write ?? ((text: string, done: (error?: Error | null) => void) => void stream.write(text, done));
  const clock = options.clock ?? (() => new Date());
  return {
    record(event: AuditEvent) {
      if (event.detail !== undefined && !auditDetailSchema.safeParse(event.detail).success) return Promise.reject(new Error('the audit event detail is not one of the known shapes'));
      const line = `${JSON.stringify({ at: clock().toISOString(), ...event })}\n`;
      return new Promise<void>((resolve, reject) => {
        write(line, (error) => (error === undefined || error === null ? resolve() : reject(new Error('the audit line could not be written'))));
      });
    },
  };
}
