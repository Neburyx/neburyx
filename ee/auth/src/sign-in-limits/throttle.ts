import { createHmac, randomBytes } from 'node:crypto';
import { clientKeyOf } from './client-key.js';

const WINDOW_MS = 60_000;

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
}

/** The times of the admitted attempts of each key, the key that was used longest ago first. */
function createWindows() {
  const held = new Map<string, readonly number[]>();
  const within = (key: string, now: number): readonly number[] => (held.get(key) ?? []).filter((time) => time > now - WINDOW_MS);
  return {
    held,
    /** How long until the key has room again; undefined when it has some now. */
    waitFor(key: string, limit: number, now: number): number | undefined {
      const times = within(key, now);
      const blocking = times[times.length - limit];
      // the answer carries whole milliseconds, and the clock does not
      return blocking === undefined ? undefined : Math.ceil(blocking + WINDOW_MS - now);
    },
    add(key: string, now: number): void {
      const times = within(key, now);
      held.delete(key);
      held.set(key, [...times, now]);
    },
    /** Drops the keys whose window is over, also those nobody asks about again. */
    sweep(now: number): void {
      for (const [key, times] of held) {
        if ((times.at(-1) ?? 0) > now - WINDOW_MS) return;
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
 * this process. Every entry is of an attempt that the total admitted, so there are never more entries than the total.
 */
export function createMemorySignInThrottle(limits: SignInLimits, report: (refused: number) => void, now: () => number = () => performance.now()): MemorySignInThrottle {
  const secret = randomBytes(32);
  const keyOf = (value: string): string => createHmac('sha256', secret).update(value).digest('base64url');
  const windows = { address: createWindows(), name: createWindows(), total: createWindows() };
  const refused = createRefusalCount(report);
  return {
    async admit({ name, clientAddress }) {
      const at = now();
      const checks = [
        { limit: 'client' as const, window: windows.address, key: keyOf(clientKeyOf(clientAddress)), max: limits.perAddress },
        ...(name === undefined ? [] : [{ limit: 'name' as const, window: windows.name, key: keyOf(name), max: limits.perName }]),
        { limit: 'total' as const, window: windows.total, key: 'total', max: limits.total },
      ];
      for (const window of Object.values(windows)) window.sweep(at);
      for (const { limit, window, key, max } of checks) {
        const retryAfterMs = window.waitFor(key, max, at);
        if (retryAfterMs === undefined) continue;
        refused();
        return { admitted: false, limit, retryAfterMs };
      }
      for (const { window, key } of checks) window.add(key, at);
      return { admitted: true };
    },
    contents: () => [windows.address.held, windows.name.held, windows.total.held],
  };
}
