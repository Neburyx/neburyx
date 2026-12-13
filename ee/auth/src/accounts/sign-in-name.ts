import type pg from 'pg';

/** Checked before lower-casing, which would turn some letters from outside this set into ones inside it. */
const SIGN_IN_NAME = /^[A-Za-z0-9._@-]{3,64}$/;

/** @public the form a name is compared in, for the other commands on an account */
export const normalizeSignInName = (name: string): string => name.toLowerCase();

/** The name as it is stored and compared, or undefined when it may not be one. */
export const signInNameOf = (name: string): string | undefined => (SIGN_IN_NAME.test(name) ? normalizeSignInName(name) : undefined);

/**
 * Makes the changes to the account of one name run one after another; held to the end of the caller's transaction, so the client must be inside one.
 * Take it first, before any row lock or other advisory lock, and for one name only, so that no two transactions can wait on each other.
 */
export async function lockSignInName(client: pg.PoolClient, signInName: string): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['sign-in-name', normalizeSignInName(signInName)])]);
}
