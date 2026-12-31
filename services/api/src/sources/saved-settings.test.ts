import { describe, expect, it, vi } from 'vitest';
import { callFor, NOW, rig, useClock } from '../testing/source-rig.js';

const slots = (queueWaitMs: number, sourceConcurrency: number) => ({ slots: { queueWaitMs, sourceConcurrency } });
const settingsOf = (drivers: ReturnType<typeof rig>['fake']['drivers']) => drivers.map((driver) => [driver.settings.maxConnectionPoolSize, driver.settings.connectionAcquisitionTimeout, driver.settings.connectionTimeout]);

describe('the driver of a read held to limits of its own', () => {
  it('takes its wait, timeout and pool size from the read, and is kept while reads ask for the same', async () => {
    useClock();
    const { executor, fake } = rig({ rows: [] });
    await executor.execute(callFor({ timeoutMs: 8000, ...slots(100, 3) }));
    await executor.execute(callFor({ timeoutMs: 8000, ...slots(100, 3) }));
    expect(settingsOf(fake.drivers)).toEqual([[6, 100, 8000]]);
    expect(fake.drivers[0]?.closeCalls).toBe(0);
  });

  it('closes the driver of earlier settings once no read holds it', async () => {
    useClock();
    const { executor, fake } = rig({ manual: true });
    const first = executor.execute(callFor({ timeoutMs: 8000, ...slots(2000, 32) }));
    await vi.advanceTimersByTimeAsync(0);
    const second = executor.execute(callFor({ timeoutMs: 1000, deadlineAt: NOW + 2000, ...slots(100, 3) }));
    await vi.advanceTimersByTimeAsync(0);
    expect(settingsOf(fake.drivers)).toEqual([[64, 2000, 8000], [6, 100, 1000]]);
    expect(fake.drivers[0]?.closeCalls).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all([first, second]);
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.drivers.map((driver) => driver.closeCalls)).toEqual([1, 0]);
  });

  it('is kept across a read of the system itself, which keeps the driver of the file’s settings beside it', async () => {
    useClock();
    const { executor, fake } = rig({ rows: [] });
    for (let round = 0; round < 2; round += 1) {
      await executor.execute(callFor({ timeoutMs: 1000, ...slots(100, 3) }));
      await executor.execute(callFor({}));
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.drivers).toHaveLength(2);
    expect(fake.drivers.map((driver) => driver.closeCalls)).toEqual([0, 0]);
  });

  it('bounds the close of its session by the read’s own timeout', async () => {
    useClock();
    const { executor, fake, logs } = rig({ rows: [], sessionClose: 'hang' });
    let closed = false;
    await executor.execute(callFor({ timeoutMs: 1000, ...slots(100, 3), onClosed: (given) => void given.then(() => (closed = true)) }));
    await vi.advanceTimersByTimeAsync(999);
    expect(closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(closed).toBe(true);
    expect(logs.map((log) => log.fields['event'])).toEqual(['source.cleanup_slow']);
    expect(fake.drivers[0]?.sessions[0]?.closeCalls).toBe(1);
  });
});
