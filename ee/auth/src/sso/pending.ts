const LIFETIME_MS = 10 * 60_000;
const MAX_HELD = 1000;
/** How long a start waits for an earlier sign-in of its browser that is committing. */
const COMMIT_WAIT_MS = 5000;

/** What a started sign-in needs when the browser comes back; it holds no personal data. */
interface PendingSignIn {
  /** The hash of the cookie of the browser that started it. */
  readonly bindingHash: string;
  readonly nonce: string;
  readonly verifier: string;
  /** Already judged: a page of the app, or `/`. */
  readonly returnPath: string;
}

/** A sign-in the callback has taken, under way until it is settled. */
interface TakenSignIn extends PendingSignIn {
  /** Asked last before the commit. False: a later start of this browser has won, and nothing may be kept. True: a later start now waits until this one is settled. */
  claim(): boolean;
  /**
   * Said once the sign-in has ended, however it ended, and releases a start that waits. `lost` says its result is to be discarded; `replaced` that the browser
   * has started again, so the binding cookie is no longer this sign-in's to drop.
   */
  settle(): { readonly lost: boolean; readonly replaced: boolean };
}

/** Temporary coordination: everything here expires and is lost at a restart. It holds which of the sign-ins of one browser may still complete. */
export interface PendingSignIns {
  isFull(): Promise<boolean>;
  /**
   * Keeps a started sign-in in place of the earlier ones of the browser, known by the binding it presented: those still to come back are dropped, and one
   * under way loses, unless it has claimed its commit, which is waited for. False, with nothing kept, when no more can be held or that wait ran out.
   */
  add(state: string, signIn: PendingSignIn, earlierBindingHash?: string): Promise<boolean>;
  /** The sign-in of the state, given once and only to the browser that started it; another browser's call leaves it held. */
  take(state: string, bindingHash: string): Promise<TakenSignIn | undefined>;
}

interface UnderWay {
  committing: boolean;
  lost: boolean;
  replaced: boolean;
  readonly settled: Promise<void>;
  readonly release: () => void;
}

function underWay(): UnderWay {
  let release = (): void => undefined;
  const settled = new Promise<void>((resolve) => (release = resolve));
  return { committing: false, lost: false, replaced: false, settled, release };
}

async function settledWithin(sign: UnderWay, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  const inTime = await Promise.race([sign.settled.then(() => true), late]);
  clearTimeout(timer);
  return inTime;
}

export function createPendingSignIns({
  now = () => Date.now(),
  limit = MAX_HELD,
  lifetimeMs = LIFETIME_MS,
  commitWaitMs = COMMIT_WAIT_MS,
}: { readonly now?: () => number; readonly limit?: number; readonly lifetimeMs?: number; readonly commitWaitMs?: number } = {}): PendingSignIns {
  const held = new Map<string, { readonly signIn: PendingSignIn; readonly expiresAt: number }>();
  /** By binding hash, which each start has one of its own. */
  const taken = new Map<string, UnderWay>();
  const dropExpired = (): void => {
    const at = now();
    for (const [state, entry] of held) if (entry.expiresAt <= at) held.delete(state);
  };
  const full = (): boolean => {
    dropExpired();
    return held.size >= limit;
  };

  /** False when the earlier sign-in is committing and does not end in time: it is then lost, and no later start waits for it again. */
  const committed = async (bindingHash: string): Promise<boolean> => {
    const earlier = taken.get(bindingHash);
    if (earlier === undefined || !earlier.committing || earlier.lost) return true;
    // before the wait: it must not drop the cookie this start is about to set
    earlier.replaced = true;
    if (await settledWithin(earlier, commitWaitMs)) return true;
    earlier.lost = true;
    return false;
  };

  const replace = (bindingHash: string, states: readonly string[]): void => {
    for (const state of states) held.delete(state);
    const earlier = taken.get(bindingHash);
    if (earlier === undefined) return;
    earlier.replaced = true;
    if (!earlier.committing) earlier.lost = true;
  };

  return {
    isFull: async () => full(),
    add: async (state, signIn, earlierBindingHash) => {
      if (earlierBindingHash !== undefined && !(await committed(earlierBindingHash))) return false;
      // nothing is awaited from here on, so starts made at once cannot pass the limit
      dropExpired();
      const replaced = [...held].filter(([, entry]) => entry.signIn.bindingHash === earlierBindingHash).map(([earlier]) => earlier);
      if (held.size - replaced.length >= limit) return false;
      if (earlierBindingHash !== undefined) replace(earlierBindingHash, replaced);
      held.set(state, { signIn, expiresAt: now() + lifetimeMs });
      return true;
    },
    take: async (state, bindingHash) => {
      dropExpired();
      const entry = held.get(state);
      if (entry === undefined || entry.signIn.bindingHash !== bindingHash) return undefined;
      held.delete(state);
      const sign = underWay();
      taken.set(bindingHash, sign);
      return {
        ...entry.signIn,
        claim: () => {
          if (sign.lost) return false;
          sign.committing = true;
          return true;
        },
        settle: () => {
          if (taken.get(bindingHash) === sign) taken.delete(bindingHash);
          sign.release();
          return { lost: sign.lost, replaced: sign.replaced };
        },
      };
    },
  };
}
