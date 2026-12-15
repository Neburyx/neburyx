import { createHmac, randomBytes } from 'node:crypto';
import { clientKeyOf } from './client-key.js';

const WINDOW_MS = 60_000;
/** The break-glass account is slowed rather than locked: one attempt in this time. */
const BREAK_GLASS_WINDOW_MS = 10_000;
/** This many failures of the break-glass sign-in within the time raise one alert, and no second one within it. */
const ALERT_FAILURES = 5;
const ALERT_WINDOW_MS = 15 * 60_000;

export interface SignInLimits {
  readonly perName: number;
  readonly perAddress: number;
  readonly total: number;
}

interface SignInAttempt {
  /** The sign-in name in the one form it is compared in; it need not be a name anybody has. Absent where an attempt names nobody, which then counts for its address and in the total. */
  readonly name?: string;
  readonly clientAddress: string | undefined;
}

type Admission = { readonly admitted: true } | { readonly admitted: false; readonly limit: 'client' | 'name' | 'total'; readonly retryAfterMs: number };

export interface SignInThrottle {
  /** Counts the attempt when no limit is reached; a refused one counts towards nothing. */
  admit(attempt: SignInAttempt): Promise<Admission>;
  /** As `admit` for a password step of the break-glass account: one in ten seconds from an address, whatever name it gives, and the total. */
  admitBreakGlass(attempt: Pick<SignInAttempt, 'clientAddress'>): Promise<Admission>;
  /** One password change in ten seconds for the account. */
  admitBreakGlassChange(userId: string): Promise<Admission>;
  /** Asked as an attempt on the break-glass account begins; what it gives goes with the attempt's failure. */
  breakGlassEpoch(): Promise<number>;
  /** Counts a failure of an attempt that began at `since`, unless an unlock came in between; gives the count when an alert is due, and undefined otherwise. */
  countBreakGlassFailure(since: number): Promise<number | undefined>;
  /** Forgets what the break-glass limits and the alert hold, when `unlockedAt` is later than every unlock it has seen: reads of the time may finish out of order. */
  forgetBreakGlass(unlockedAt: number | undefined): void;
}

/** The times of the admitted attempts of each key, the key that was used longest ago first. */
function createWindows(windowMs: number = WINDOW_MS) {
  const held = new Map<string, readonly number[]>();
  const within = (key: string, now: number): readonly number[] => (held.get(key) ?? []).filter((time) => time > now - windowMs);
  return {
    held,
    /** How long until the key has room again; undefined when it has some now. */
    waitFor(key: string, limit: number, now: number): number | undefined {
      const times = within(key, now);
      const blocking = times[times.length - limit];
      // the answer carries whole milliseconds, and the clock does not
      return blocking === undefined ? undefined : Math.ceil(blocking + windowMs - now);
    },
    add(key: string, now: number): void {
      const times = within(key, now);
      held.delete(key);
      held.set(key, [...times, now]);
    },
    /** Drops the keys whose window is over, also those nobody asks about again. */
    sweep(now: number): void {
      for (const [key, times] of held) {
        if ((times.at(-1) ?? 0) > now - windowMs) return;
        held.delete(key);
      }
    },
  };
}

/** Says how many attempts were refused, in one report a minute at the most. */
function createRefusalCount(report: (refused: number) => void): () => void {
  let refused = 0;
  return () => {
    refused += 1;
    if (refused > 1) return;
    setTimeout(() => {
      report(refused);
      refused = 0;
    }, WINDOW_MS).unref();
  };
}

export interface MemorySignInThrottle extends SignInThrottle {
  /** @public read by the tests of what is kept */
  readonly contents: () => readonly ReadonlyMap<string, readonly number[]>[];
}

/**
 * The clock is one that only moves forward: a step of the host's clock must neither keep a name blocked nor empty the windows.
 * Kept in the process, so the counts start again with it. A name or an address is held only as a hash under a key of
 * this process. Every entry but the one of a password change is of an attempt that the total admitted, so there are never more entries than the total and one.
 */
export function createMemorySignInThrottle(limits: SignInLimits, report: (refused: number) => void, now: () => number = () => performance.now()): MemorySignInThrottle {
  const secret = randomBytes(32);
  const keyOf = (value: string): string => createHmac('sha256', secret).update(value).digest('base64url');
  const windows = { address: createWindows(), name: createWindows(), total: createWindows(), breakGlass: createWindows(BREAK_GLASS_WINDOW_MS), change: createWindows(BREAK_GLASS_WINDOW_MS) };
  const refused = createRefusalCount(report);
  const address = (clientAddress: string | undefined) => keyOf(clientKeyOf(clientAddress));
  const total = { limit: 'total' as const, window: windows.total, key: 'total', max: limits.total };
  // no more than the failures that raise an alert are held: one more says nothing new
  let failures: readonly number[] = [];
  let alertedAt: number | undefined;
  let seenUnlock = 0;
  let epoch = 0;

  /** Counts the attempt in every window when each has room. */
  async function admitted(checks: readonly { readonly limit: 'client' | 'name' | 'total'; readonly window: ReturnType<typeof createWindows>; readonly key: string; readonly max: number }[]): Promise<Admission> {
    const at = now();
    for (const window of Object.values(windows)) window.sweep(at);
    for (const { limit, window, key, max } of checks) {
      const retryAfterMs = window.waitFor(key, max, at);
      if (retryAfterMs === undefined) continue;
      refused();
      return { admitted: false, limit, retryAfterMs };
    }
    for (const { window, key } of checks) window.add(key, at);
    return { admitted: true };
  }

  return {
    admit: ({ name, clientAddress }) =>
      admitted([
        { limit: 'client', window: windows.address, key: address(clientAddress), max: limits.perAddress },
        ...(name === undefined ? [] : [{ limit: 'name' as const, window: windows.name, key: keyOf(name), max: limits.perName }]),
        total,
      ]),
    admitBreakGlass: ({ clientAddress }) => admitted([{ limit: 'client', window: windows.breakGlass, key: address(clientAddress), max: 1 }, total]),
    admitBreakGlassChange: (userId) => admitted([{ limit: 'client', window: windows.change, key: keyOf(userId), max: 1 }]),
    breakGlassEpoch: async () => epoch,
    countBreakGlassFailure: async (since) => {
      if (since !== epoch) return undefined;
      const at = now();
      failures = [...failures.filter((time) => time > at - ALERT_WINDOW_MS), at].slice(-ALERT_FAILURES);
      if (failures.length < ALERT_FAILURES || (alertedAt !== undefined && alertedAt > at - ALERT_WINDOW_MS)) return undefined;
      alertedAt = at;
      return failures.length;
    },
    forgetBreakGlass(unlockedAt) {
      if (unlockedAt === undefined || unlockedAt <= seenUnlock) return;
      seenUnlock = unlockedAt;
      epoch += 1;
      windows.breakGlass.held.clear();
      windows.change.held.clear();
      failures = [];
      alertedAt = undefined;
    },
    contents: () => [windows.address.held, windows.name.held, windows.total.held, windows.breakGlass.held, windows.change.held],
  };
}
