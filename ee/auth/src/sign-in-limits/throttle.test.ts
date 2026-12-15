import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemorySignInThrottle } from './throttle.js';

const LIMITS = { perName: 2, perAddress: 3, total: 5 };

afterEach(() => vi.useRealTimers());

function rig(limits = LIMITS) {
  let now = 1_000_000;
  const reports: number[] = [];
  const throttle = createMemorySignInThrottle(limits, (refused) => reports.push(refused), () => now);
  const admit = (name: string, clientAddress = `192.0.2.${name.length}`) => throttle.admit({ name, clientAddress });
  return { throttle, admit, reports, move: (ms: number) => (now += ms), sizes: () => throttle.contents().map((store) => store.size) };
}

describe('the limits on sign-in attempts', () => {
  it('admits a name so often in any 60 seconds, and says how long to wait', async () => {
    const { admit, move } = rig();
    await admit('ada', '192.0.2.1');
    move(20_000);
    await admit('ada', '192.0.2.2');
    move(10_000);

    expect(await admit('ada', '192.0.2.3')).toEqual({ admitted: false, limit: 'name', retryAfterMs: 30_000 });
    move(29_999);
    expect(await admit('ada', '192.0.2.3')).toMatchObject({ admitted: false, retryAfterMs: 1 });
    move(1);
    expect(await admit('ada', '192.0.2.3')).toEqual({ admitted: true });
    // the window slides: the second attempt is still in it
    expect(await admit('ada', '192.0.2.4')).toMatchObject({ admitted: false, limit: 'name', retryAfterMs: 20_000 });
  });

  it('admits an address so often whatever the name, and everybody so often together', async () => {
    const { admit } = rig();
    for (const name of ['a', 'b', 'c']) expect(await admit(name, '192.0.2.1')).toEqual({ admitted: true });
    expect(await admit('d', '192.0.2.1')).toMatchObject({ admitted: false, limit: 'client' });
    for (const [name, address] of [['d', '192.0.2.4'], ['e', '192.0.2.5']] as const) expect(await admit(name, address)).toEqual({ admitted: true });
    expect(await admit('f', '192.0.2.6')).toMatchObject({ admitted: false, limit: 'total' });
  });

  it('counts an attempt that names nobody for its address and the total alone', async () => {
    const { throttle, sizes } = rig();
    for (let made = 0; made < 3; made += 1) expect(await throttle.admit({ clientAddress: '192.0.2.1' })).toEqual({ admitted: true });

    expect(await throttle.admit({ clientAddress: '192.0.2.1' })).toMatchObject({ admitted: false, limit: 'client' });
    expect(await throttle.admit({ clientAddress: '192.0.2.2' })).toEqual({ admitted: true });
    expect(sizes()).toEqual([2, 0, 1, 0, 0]);
  });

  it('counts a refused attempt towards nothing', async () => {
    const { admit, throttle } = rig({ perName: 1, perAddress: 100, total: 3 });
    await admit('ada', '192.0.2.1');
    const before = JSON.stringify(throttle.contents().map((store) => [...store]));

    for (let tries = 0; tries < 10; tries += 1) expect(await admit('ada', `192.0.2.${tries}`)).toMatchObject({ limit: 'name' });

    expect(JSON.stringify(throttle.contents().map((store) => [...store]))).toBe(before);
    for (const name of ['b', 'c']) expect(await admit(name)).toEqual({ admitted: true });
  });

  it('keeps no more entries than the total, and drops those whose time is over', async () => {
    const { admit, move, sizes } = rig();
    for (let at = 0; at < 200; at += 1) await admit(`name-${at}`, `198.51.100.${at}`);
    expect(sizes()).toEqual([5, 5, 1, 0, 0]);

    move(60_000);
    await admit('another', '203.0.113.1');

    expect(sizes()).toEqual([1, 1, 1, 0, 0]);
  });

  it('says to wait in whole milliseconds', async () => {
    const { admit, move } = rig({ perName: 1, perAddress: 100, total: 100 });
    await admit('ada');
    move(0.25);

    expect(await admit('ada')).toMatchObject({ retryAfterMs: 60_000 });
  });

  it('keeps no name and no address, only hashes', async () => {
    const { admit, throttle } = rig();
    await admit('ada.lovelace', '192.0.2.77');

    const kept = JSON.stringify(throttle.contents().map((store) => [...store.keys()]));
    expect(kept).not.toContain('ada.lovelace');
    expect(kept).not.toContain('192.0.2.77');
  });

  it('reports the refusals of a flood once a minute, as a count', async () => {
    vi.useFakeTimers();
    const { admit, reports } = rig({ perName: 1, perAddress: 100, total: 100 });
    await admit('ada');
    for (let tries = 0; tries < 30; tries += 1) await admit('ada');
    expect(reports).toEqual([]);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(reports).toEqual([30]);

    await admit('ada');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reports).toEqual([30, 1]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(reports).toEqual([30, 1]);
  });
});

describe('the limits of the break-glass account', () => {
  const limits = { perName: 100, perAddress: 100, total: 3 };

  it('admit one password step from an address in ten seconds, and count it in the total', async () => {
    let clock = 0;
    const throttle = createMemorySignInThrottle(limits, () => undefined, () => clock);
    const from = (clientAddress: string) => throttle.admitBreakGlass({ clientAddress });

    expect(await from('203.0.113.1')).toEqual({ admitted: true });
    clock = 4_000;
    expect(await from('203.0.113.1')).toEqual({ admitted: false, limit: 'client', retryAfterMs: 6_000 });
    expect(await from('203.0.113.2')).toEqual({ admitted: true });
    clock = 10_001;
    expect(await from('203.0.113.1')).toEqual({ admitted: true });
    expect(await from('203.0.113.3')).toMatchObject({ admitted: false, limit: 'total' });
  });

  it('admit one password change in ten seconds for the account, outside the total', async () => {
    let clock = 0;
    const throttle = createMemorySignInThrottle(limits, () => undefined, () => clock);

    for (let change = 0; change < 5; change += 1, clock += 10_001) expect(await throttle.admitBreakGlassChange('an-account')).toEqual({ admitted: true });
    clock -= 10_000;
    expect(await throttle.admitBreakGlassChange('an-account')).toMatchObject({ admitted: false });
  });

  it('hold no address and no account id, and drop a key once its window is over', async () => {
    let clock = 0;
    const throttle = createMemorySignInThrottle(limits, () => undefined, () => clock);
    await throttle.admitBreakGlass({ clientAddress: '203.0.113.1' });
    await throttle.admitBreakGlassChange('an-account');

    const kept = () => throttle.contents().flatMap((window) => [...window.keys()]);
    expect(kept().join()).not.toMatch(/203\.0\.113|an-account/);
    clock = 61_000;
    await throttle.admitBreakGlass({ clientAddress: '203.0.113.2' });
    expect(kept()).toHaveLength(2);
  });
});

describe('an unlock of the break-glass account', () => {
  it('clears once, and a time read late from before it clears nothing', async () => {
    const throttle = createMemorySignInThrottle({ perName: 1, perAddress: 1, total: 100 }, () => undefined, () => 0);
    const attempt = () => throttle.admitBreakGlass({ clientAddress: '192.0.2.1' });
    await attempt();

    throttle.forgetBreakGlass(2);
    expect(await attempt()).toEqual({ admitted: true });
    for (const late of [2, 1, undefined]) throttle.forgetBreakGlass(late);
    expect(await attempt()).toMatchObject({ admitted: false });
  });
});

describe('the failures counted toward the alert', () => {
  it('leave out those of attempts that began before an unlock', async () => {
    const throttle = createMemorySignInThrottle({ perName: 1, perAddress: 1, total: 100 }, () => undefined, () => 0);
    const before = await throttle.breakGlassEpoch();
    throttle.forgetBreakGlass(1);

    for (let pending = 0; pending < 6; pending += 1) expect(await throttle.countBreakGlassFailure(before)).toBeUndefined();
    const after = await throttle.breakGlassEpoch();
    const counted = [];
    for (let failure = 0; failure < 5; failure += 1) counted.push(await throttle.countBreakGlassFailure(after));
    expect(counted).toEqual([undefined, undefined, undefined, undefined, 5]);
  });
});
