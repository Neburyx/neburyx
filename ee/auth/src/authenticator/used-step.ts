import type pg from 'pg';

/**
 * Records the step of an accepted code; false when that step or a later one was used already, so a code works once.
 * With a version, false too when the credentials have changed since it was read, and nothing is written.
 */
export async function acceptTotpStep(database: pg.Pool | pg.PoolClient, userId: string, step: number, credentialVersion?: number): Promise<boolean> {
  const result = await database.query(
    'UPDATE local_credentials SET totp_last_step = $2 WHERE user_id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2) AND ($3::integer IS NULL OR credential_version = $3)',
    [userId, step, credentialVersion ?? null],
  );
  return result.rowCount === 1;
}
