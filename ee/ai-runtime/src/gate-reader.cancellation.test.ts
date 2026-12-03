import { describe, expect, it } from 'vitest';
import { createGateReader } from './gate-reader.js';
import { never, optionsOf, reading, recordingGate } from './testing/gate-reader-support.js';

const ref = { entityType: 'Item', stableId: 'a-1' };
const run = { operation: 'expand', parameters: { ref } };
const elements = { operation: 'elements', parameters: { ids: ['a'] } };
const gateOf = <T>() => {
  let release: (value: T) => void = () => undefined;
  const pending = new Promise<T>((resolve) => (release = resolve));
  return { pending, release };
};

describe('cancellation of a read', () => {
  it('rejects at once when the signal is already aborted, with no call', async () => {
    const { gate, calls } = recordingGate();
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    await expect(createGateReader(optionsOf(gate)).read(run, controller.signal)).rejects.toThrow('stop');
    expect(calls.log).toEqual([]);
  });

  it('starts no source work when the abort comes during the readable check, even if the check then succeeds', async () => {
    const hold = gateOf<void>();
    const { gate, calls } = recordingGate({ sourceReadable: () => hold.pending });
    const controller = new AbortController();
    const read = createGateReader(optionsOf(gate)).read(run, controller.signal);
    controller.abort(new Error('stop'));
    hold.release();
    await expect(read).rejects.toThrow('stop');
    expect(calls.runs).toEqual([]);
  });

  it('rejects while a run is pending; the run still completes in the gate, and its result is neither returned nor used', async () => {
    const hold = gateOf<{ status: 'ok'; result: never }>();
    let projected = 0;
    let finished = 0;
    const { gate, calls } = recordingGate({ run: async () => (await hold.pending, finished++, hold.pending) });
    const base = optionsOf(gate);
    const operations = base.operations.map((operation) => (operation.descriptor.name === 'expand' ? { ...operation, project: (answer: never) => (projected++, operation.project(answer)) } : operation));
    const controller = new AbortController();
    const read = createGateReader({ ...base, operations }).read(run, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort(new Error('stop'));
    await expect(read).rejects.toThrow('stop');
    hold.release({ status: 'ok', result: {} as never });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(calls.runs).toHaveLength(1);
    expect(finished).toBe(1);
    expect(projected).toBe(0);
  });

  it('starts no investigation check when the abort comes during the source check', async () => {
    const hold = gateOf<void>();
    const { gate, calls } = recordingGate({ sourceReadable: () => hold.pending });
    const controller = new AbortController();
    const read = createGateReader(optionsOf(gate, { binding: { sourceId: 'src-1', investigationId: 'inv-1', mask: false } })).read(run, controller.signal);
    controller.abort(new Error('stop'));
    hold.release();
    await expect(read).rejects.toThrow('stop');
    expect(calls.log).toEqual(['sourceReadable']);
  });

  it('passes the signal to an element read and aborts it when the read aborts', async () => {
    const hold = gateOf<ReturnType<typeof reading>>();
    const { gate, calls } = recordingGate({ reading: () => hold.pending });
    const controller = new AbortController();
    const read = createGateReader(optionsOf(gate)).read(elements, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const given = calls.elements[0]?.scope.signal;
    expect(given?.aborted).toBe(false);
    controller.abort(new Error('stop'));
    await expect(read).rejects.toThrow('stop');
    expect(given?.aborted).toBe(true);
    hold.release(reading());
  });

  it('ends only the wait of a run on the deadline, and aborts an element read', async () => {
    const hold = gateOf<ReturnType<typeof reading>>();
    const slow = recordingGate({ run: () => new Promise(() => undefined) });
    await expect(createGateReader(optionsOf(slow.gate)).read({ ...run, limits: { deadlineMs: 10 } }, never)).rejects.toThrow();
    expect(slow.calls.runs).toHaveLength(1);
    const reads = recordingGate({ reading: () => hold.pending });
    await expect(createGateReader(optionsOf(reads.gate)).read({ ...elements, limits: { deadlineMs: 10 } }, never)).rejects.toThrow();
    expect(reads.calls.elements[0]?.scope.signal?.aborted).toBe(true);
    hold.release(reading());
  });
});
