import type pg from 'pg';

/**
 * Records the step of an accepted code; false when that step or a later one was used already, so a code works once.
 * With the credentials it was checked against, false too when they have changed since, and nothing is written: the
 * version, and the hash, which also tells a row made anew from the lost one whose version it repeats.
 */
export async function acceptTotpStep(database: pg.Pool | pg.PoolClient, userId: string, step: number, credentialVersion?: number, passwordHash?: string): Promise<boolean> {
  const result = await database.query(
    'UPDATE local_credentials SET totp_last_step = $2 WHERE user_id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2) AND ($3::integer IS NULL OR credential_version = $3) AND ($4::text IS NULL OR password_hash = $4)',
    [userId, step, credentialVersion ?? null, passwordHash ?? null],
  );
  return result.rowCount === 1;
}
