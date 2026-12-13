const LIFETIME_MS = 10 * 60_000;
const MAX_HELD = 1000;

/** What a started sign-in needs when the browser comes back; it holds no personal data. */
interface PendingSignIn {
  /** The hash of the cookie of the browser that started it. */
  readonly bindingHash: string;
  readonly nonce: string;
  readonly verifier: string;
  /** Already judged: a page of the app, or `/`. */
  readonly returnPath: string;
}

/** Temporary coordination: everything here expires and is lost at a restart. */
export interface PendingSignIns {
  isFull(): Promise<boolean>;
  /** False, with nothing kept, when no more can be held. */
  add(state: string, signIn: PendingSignIn): Promise<boolean>;
  /** The sign-in of the state, given once and only to the browser that started it; another browser's call leaves it held. */
  take(state: string, bindingHash: string): Promise<PendingSignIn | undefined>;
}

export function createPendingSignIns({ now = () => Date.now(), limit = MAX_HELD, lifetimeMs = LIFETIME_MS }: { readonly now?: () => number; readonly limit?: number; readonly lifetimeMs?: number } = {}): PendingSignIns {
  const held = new Map<string, { readonly signIn: PendingSignIn; readonly expiresAt: number }>();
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
    // nothing is awaited between the count and the keeping, so starts made at once cannot pass the limit
    add: async (state, signIn) => {
      if (full()) return false;
      held.set(state, { signIn, expiresAt: now() + lifetimeMs });
      return true;
    },
    take: async (state, bindingHash) => {
      dropExpired();
      const entry = held.get(state);
      if (entry === undefined || entry.signIn.bindingHash !== bindingHash) return undefined;
      held.delete(state);
      return entry.signIn;
    },
  };
}
