import { createHash, randomBytes } from 'node:crypto';

const TOKEN_BYTES = 32;

/** @public read by the test of the limits */
export const CHALLENGE_LIMITS = { lifetimeMs: 5 * 60_000, held: 10_000 };

export interface ChallengeAccount {
  readonly userId: string;
  readonly credentialVersion: number;
  /** A keyed digest of the password hash: unique to one setting of the password, also where a row made anew repeats a version, and no verifier to test a guess against. */
  readonly credentialDigest: string;
}

/** What the password step learned, kept for the code step: never the password or the name. */
export type LoginChallenge = {
  /** A digest of the pre-session value of the browser that asked. */
  readonly browser: string;
} & (
  | { readonly account: ChallengeAccount; readonly passwordOk: boolean }
  /** The name is not that of an active local account. */
  | { readonly account: undefined; readonly passwordOk: false }
);

export interface LoginChallenges {
  open(challenge: LoginChallenge): Promise<string>;
  /** The challenge of a token, once: it is gone whatever the caller then does with it. */
  take(token: string): Promise<LoginChallenge | undefined>;
}

const keyOf = (token: string): string => createHash('sha256').update(token).digest('base64url');

/** Kept in the process, so a restart ends every sign-in in progress. When full, the oldest is dropped. */
export function createMemoryLoginChallenges(now: () => number = () => Date.now(), limits = CHALLENGE_LIMITS): LoginChallenges & { readonly contents: () => ReadonlyMap<string, object> } {
  const held = new Map<string, { readonly challenge: LoginChallenge; readonly expiresAt: number }>();
  return {
    async open(challenge) {
      const [oldest] = held.keys();
      if (held.size >= limits.held && oldest !== undefined) held.delete(oldest);
      const token = randomBytes(TOKEN_BYTES).toString('base64url');
      held.set(keyOf(token), { challenge, expiresAt: now() + limits.lifetimeMs });
      return token;
    },
    async take(token) {
      const key = keyOf(token);
      const found = held.get(key);
      held.delete(key);
      return found === undefined || found.expiresAt <= now() ? undefined : found.challenge;
    },
    contents: () => held,
  };
}
