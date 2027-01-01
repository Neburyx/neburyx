import { recordsGroups, type AuditCounts, type AuditEvent, type AuditSink, type GroupedAuditSink } from '@neburyx/contracts';
import { createAuditQueue, type AuditLogger, type AuditQueue } from './queue.js';
import type { AuditSettings, AuditSinkName } from './settings.js';
import { createAuditStore, type AuditStore } from './store-sink.js';
import { createStdoutSink } from './stdout-sink.js';
import { notingRefusals } from '../seams/refusal-note.js';

/** The counts of every queue of the process added together. */
export function combinedCounts(counters: readonly (() => AuditCounts)[]): AuditCounts {
  return counters.map((counts) => counts()).reduce((sum, counts) => ({ written: sum.written + counts.written, failed: sum.failed + counts.failed, dropped: sum.dropped + counts.dropped, queued: sum.queued + counts.queued }), { written: 0, failed: 0, dropped: 0, queued: 0 });
}

/** Stops every queue under one deadline, so a graceful stop waits for the slowest and not for each in turn. */
export async function stopQueues(queues: readonly ({ stop(limitMs: number): Promise<void> } | undefined)[], limitMs: number): Promise<void> {
  await Promise.all(queues.map((queue) => queue?.stop(limitMs)));
}

/** The store of a command of the host, which runs beside the application: what it writes is written before the command goes on, and it has no queue. */
export function createCommandAuditStore(context: Parameters<typeof createAuditStore>[0]): AuditStore {
  return createAuditStore(context);
}

export interface AuditWiringInput {
  readonly sinkNames: readonly AuditSinkName[];
  /** The built-in store: every event of a read and every event of a privileged action is written to it, whatever the sinks chosen. */
  readonly store: AuditStore;
  readonly settings: AuditSettings;
  readonly logger: AuditLogger;
  readonly stdout?: AuditSink;
}

export interface AuditWiring {
  /** The queue of ordinary events: the built-in store and, when chosen, stdout. */
  readonly queue: AuditQueue;
  /** Where ordinary events of the application go. */
  readonly audit: AuditSink;
  /** Where the event of a read of a source goes: the built-in store, awaited, so a failure refuses the read; the stdout copy, when chosen, is queued after the store has accepted the event (inside a caller's transaction, after its commit) and never delays or refuses the read. */
  readonly readAudit: AuditSink;
  /** Where the events of privileged actions go, written directly: the built-in store. Never the queue. */
  readonly privilegedAudit: AuditSink;
  /** The queue that holds only the stdout copies of read events; absent when stdout is not chosen. */
  readonly copyQueue: AuditQueue | undefined;
}

/** The copies of the events of one change, handed over half a queue at a time: more at once than the queue holds would be dropped. */
async function copyAll(queue: AuditQueue, events: readonly AuditEvent[], queueSize: number): Promise<void> {
  const step = Math.max(1, Math.floor(queueSize / 2));
  for (let from = 0; from < events.length; from += step) {
    await Promise.all(events.slice(from, from + step).map((event) => queue.sink.record(event)));
    await queue.idle();
  }
}

/** Ordinary events go through one queue to the sinks the operator chose; the events of reads and of privileged actions go to the built-in store directly, whichever sinks are chosen. */
export function wireAudit(input: AuditWiringInput): AuditWiring {
  const stdout = input.sinkNames.includes('stdout');
  const stdoutSink = stdout ? (input.stdout ?? createStdoutSink()) : undefined;
  const queue = createAuditQueue({ sinks: [{ name: 'postgres', sink: input.store.ordinary }, ...(stdoutSink === undefined ? [] : [{ name: 'stdout', sink: stdoutSink }])], settings: input.settings, logger: input.logger });
  const copyQueue = stdoutSink === undefined ? undefined : createAuditQueue({ sinks: [{ name: 'stdout', sink: stdoutSink }], settings: input.settings, logger: input.logger });
  const stored = input.store.sink;
  const many: Partial<Pick<GroupedAuditSink, 'recordAll'>> = !recordsGroups(stored)
    ? {}
    : {
        async recordAll(events, options) {
          await stored.recordAll(events, options);
          if (copyQueue !== undefined) options.transaction.afterCommit?.(() => void copyAll(copyQueue, events, input.settings.queueSize));
        },
      };
  return {
    queue,
    audit: notingRefusals(queue.sink),
    readAudit: notingRefusals({
      async record(event, options) {
        await input.store.sink.record(event, options);
        if (copyQueue === undefined) return;
        // an event in a caller's transaction is not stored until that commits
        if (options?.transaction === undefined) await copyQueue.sink.record(event);
        else options.transaction.afterCommit?.(() => void copyQueue.sink.record(event));
      },
      ...many,
    }),
    privilegedAudit: input.store.sink,
    copyQueue,
  };
}
