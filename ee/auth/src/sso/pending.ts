const LIFETIME_MS = 10 * 60_000;
const MAX_HELD = 1000;
/** How long a start waits for an earlier sign-in of its browser that is committing. */
const COMMIT_WAIT_MS = 5000;

/** What a started sign-in needs when the browser comes back; it holds no personal data. */
interface PendingSignIn {
  /** The hash of the cookie that binds the sign-in to the browser. */
  readonly bindingHash: string;
  /** The hash of the value the browser held before it started: the same for every start of it. */
  readonly browserHash: string;
  readonly nonce: string;
  readonly verifier: string;
  /** Already judged: a page of the app, or `/`. */
  readonly returnPath: string;
}

/** A sign-in the callback has taken, under way until it is settled. */
interface TakenSignIn extends PendingSignIn {
  /** Asked last before the commit. False: a later start of this browser has won, and nothing may be kept. True: a later start now waits until this one is settled. */
  claim(): boolean;
  /** Said once the sign-in has ended, however it ended, and releases a start that waits. True: its result is to be discarded. */
  settle(): boolean;
}

/** Temporary coordination: everything here expires and is lost at a restart. It holds which of the sign-ins of one browser may still complete. */
export interface PendingSignIns {
  isFull(): Promise<boolean>;
  /**
   * Keeps a started sign-in in place of the earlier ones of its browser: those still to come back are dropped, and one under way loses, unless it has
   * claimed its commit, which is waited for. False, with nothing kept, when no more can be held or that wait ran out.
   */
  add(state: string, signIn: PendingSignIn): Promise<boolean>;
  /** The sign-in of the state, given once and only to the browser that started it; another browser's call leaves it held. */
  take(state: string, bindingHash: string): Promise<TakenSignIn | undefined>;
}

interface UnderWay {
  committing: boolean;
  lost: boolean;
  readonly settled: Promise<void>;
  readonly release: () => void;
}

function underWay(): UnderWay {
  let release = (): void => undefined;
  const settled = new Promise<void>((resolve) => (release = resolve));
  return { committing: false, lost: false, settled, release };
}

export function createPendingSignIns({
  now = () => Date.now(),
  limit = MAX_HELD,
  lifetimeMs = LIFETIME_MS,
  commitWaitMs = COMMIT_WAIT_MS,
}: { readonly now?: () => number; readonly limit?: number; readonly lifetimeMs?: number; readonly commitWaitMs?: number } = {}): PendingSignIns {
  const held = new Map<string, { readonly signIn: PendingSignIn; readonly expiresAt: number }>();
  /** The last sign-in taken of each browser, while it is under way. */
  const taken = new Map<string, UnderWay>();
  const dropExpired = (): void => {
    const at = now();
    for (const [state, entry] of held) if (entry.expiresAt <= at) held.delete(state);
  };
  const full = (): boolean => {
    dropExpired();
    return held.size >= limit;
  };

  return {
    isFull: async () => full(),
    add: async (state, signIn) => {
      const { browserHash } = signIn;
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), commitWaitMs)));
      try {
        let earlier = taken.get(browserHash);
        // asked again after each wait: only the check that finds nothing committing may be followed by the replacement, with nothing awaited between
        while (earlier !== undefined && earlier.committing && !earlier.lost) {
          if ((await Promise.race([earlier.settled, late])) === 'late') {
            earlier.lost = true;
            return false;
          }
          earlier = taken.get(browserHash);
        }
        dropExpired();
        const replaced = [...held].filter(([, entry]) => entry.signIn.browserHash === browserHash).map(([other]) => other);
        if (held.size - replaced.length >= limit) return false;
        for (const other of replaced) held.delete(other);
        if (earlier !== undefined) earlier.lost = true;
        held.set(state, { signIn, expiresAt: now() + lifetimeMs });
        return true;
      } finally {
        clearTimeout(timer);
      }
    },
    take: async (state, bindingHash) => {
      dropExpired();
      const entry = held.get(state);
      if (entry === undefined || entry.signIn.bindingHash !== bindingHash) return undefined;
      held.delete(state);
      const sign = underWay();
      const { browserHash } = entry.signIn;
      taken.set(browserHash, sign);
      return {
        ...entry.signIn,
        claim: () => {
          if (sign.lost) return false;
          sign.committing = true;
          return true;
        },
        settle: () => {
          if (taken.get(browserHash) === sign) taken.delete(browserHash);
          sign.release();
          return sign.lost;
        },
      };
    },
  };
}
