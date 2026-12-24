import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { withRefusalNote, type RefusalNote } from '../seams/refusal-note.js';
import { describe, expect, it, vi } from 'vitest';
import type { AuditStore } from './store-sink.js';
import { stopQueues, wireAudit } from './wiring.js';

const SETTINGS = { queueSize: 10, retryLimit: 0, retryWaitMs: 10, writeTimeoutMs: 1000 };
const logger = { warn: () => undefined };
const event: AuditEvent = { actorId: 'u-1', actorRole: 'investigator', action: 'graph.expand', result: 'success', traceId: 'tr-1' };

function recorder(): { readonly sink: AuditSink; readonly seen: string[] } {
  const seen: string[] = [];
  return { seen, sink: { record: (recorded) => (seen.push(recorded.action), Promise.resolve()) } };
}

const storeOf = (sink: AuditSink): AuditStore => ({ sink, ordinary: sink, counts: () => ({ written: 0, failed: 0, dropped: 0, queued: 0 }), counters: () => ({ written: 0, refused: 0, saturated: 0, timedOut: 0, lateAcknowledged: 0, unknownCommit: 0, outstanding: 0, batches: 0 }), closeAdmission: () => undefined, probe: () => Promise.resolve(), close: () => Promise.resolve() });

describe('where the audit events go', () => {
  it('sends ordinary events through the queue to the built-in store, and the events of reads and privileged actions straight to it', async () => {
    const store = recorder();
    const wiring = wireAudit({ sinkNames: ['postgres'], store: storeOf(store.sink), settings: SETTINGS, logger });
    expect(wiring.privilegedAudit).toBe(store.sink);
    await wiring.audit.record(event);
    await vi.waitFor(() => expect(store.seen).toEqual(['graph.expand']));
    await wiring.readAudit.record({ ...event, action: 'entity.load' });
    expect(store.seen).toContain('entity.load');
    expect(wiring.copyQueue).toBeUndefined();
  });

  it('writes the event of a read to the store before it answers, and does not answer when the store refuses it', async () => {
    const down: AuditSink = { record: () => Promise.reject(new Error('down')) };
    const out = recorder();
    const wiring = wireAudit({ sinkNames: ['postgres', 'stdout'], store: storeOf(down), settings: SETTINGS, logger, stdout: out.sink });
    await expect(wiring.readAudit.record(event)).rejects.toThrow('down');
    await vi.waitFor(() => expect(wiring.copyQueue?.counts().queued).toBe(0));
    // no copy of an event the store did not take
    expect(out.seen).toEqual([]);
  });

  it('copies the event of a read to stdout after the store has taken it, and a broken stdout neither delays nor refuses the read', async () => {
    const store = recorder();
    const broken: AuditSink = { record: () => Promise.reject(new Error('stdout is closed')) };
    const wiring = wireAudit({ sinkNames: ['postgres', 'stdout'], store: storeOf(store.sink), settings: SETTINGS, logger, stdout: broken });
    await expect(wiring.readAudit.record(event)).resolves.toBeUndefined();
    expect(store.seen).toEqual(['graph.expand']);
    await vi.waitFor(() => expect(wiring.copyQueue?.counts().failed).toBe(1));
  });

  it('copies an event written in a transaction only once that transaction has committed, and never one that did not', async () => {
    const out = recorder();
    const wiring = wireAudit({ sinkNames: ['postgres', 'stdout'], store: storeOf(recorder().sink), settings: SETTINGS, logger, stdout: out.sink });
    const commit: (() => void)[] = [];
    const query = () => Promise.resolve();
    await wiring.readAudit.record({ ...event, action: 'rolled.back' }, { transaction: { query, afterCommit: () => undefined } });
    await wiring.readAudit.record({ ...event, action: 'commit.unknown' }, { transaction: { query } });
    await wiring.readAudit.record({ ...event, action: 'committed' }, { transaction: { query, afterCommit: (run) => commit.push(run) } });
    await vi.waitFor(() => expect(wiring.copyQueue?.counts().queued).toBe(0));
    expect(out.seen).toEqual([]);
    for (const run of commit) run();
    await vi.waitFor(() => expect(out.seen).toEqual(['committed']));
  });

  it('sends each ordinary event to both sinks when both are chosen', async () => {
    const store = recorder();
    const out = recorder();
    const wiring = wireAudit({ sinkNames: ['postgres', 'stdout'], store: storeOf(store.sink), settings: SETTINGS, logger, stdout: out.sink });
    await wiring.audit.record(event);
    await vi.waitFor(() => expect([store.seen, out.seen]).toEqual([['graph.expand'], ['graph.expand']]));
  });

  it('keeps a privileged event off stdout and on the store, and refuses nothing for ordinary events when the store is down', async () => {
    const down: AuditSink = { record: () => Promise.reject(new Error('down')) };
    const out = recorder();
    const wiring = wireAudit({ sinkNames: ['postgres', 'stdout'], store: storeOf(down), settings: SETTINGS, logger, stdout: out.sink });
    await expect(wiring.privilegedAudit.record(event)).rejects.toThrow('down');
    await expect(wiring.audit.record(event)).resolves.toBeUndefined();
    await vi.waitFor(() => expect(out.seen).toEqual(['graph.expand']));
  });

  it('never makes the privileged member or the read member the queue, whatever the sinks', () => {
    for (const sinkNames of [['postgres'], ['postgres', 'stdout']] as const) {
      const wiring = wireAudit({ sinkNames, store: storeOf(recorder().sink), settings: SETTINGS, logger, stdout: recorder().sink });
      expect(wiring.privilegedAudit).not.toBe(wiring.queue.sink);
      expect(wiring.readAudit).not.toBe(wiring.queue.sink);
    }
  });

  it('tells the answer being made of a denied event handed to either member, and of no other result', async () => {
    const wiring = wireAudit({ sinkNames: ['postgres'], store: storeOf(recorder().sink), settings: SETTINGS, logger });
    for (const member of [wiring.audit, wiring.readAudit]) {
      const note: RefusalNote = { traceId: event.traceId };
      await withRefusalNote(note, () => member.record(event));
      expect(note.denied).toBeUndefined();
      await withRefusalNote(note, () => member.record({ ...event, result: 'denied' }));
      expect(note.denied).toEqual({ action: 'graph.expand' });
    }
  });
});

describe('stopping every queue', () => {
  it('waits for all of them under one deadline and not for each in turn, and ignores a queue that was never built', async () => {
    vi.useFakeTimers();
    try {
      const stops: number[] = [];
      const slow = { stop: (limit: number) => new Promise<void>((resolve) => setTimeout(() => (stops.push(limit), resolve()), limit)) };
      const done = stopQueues([slow, undefined, slow, slow], 5000);
      await vi.advanceTimersByTimeAsync(5000);
      await done;
      expect(stops).toEqual([5000, 5000, 5000]);
    } finally {
      vi.useRealTimers();
    }
  });
});
