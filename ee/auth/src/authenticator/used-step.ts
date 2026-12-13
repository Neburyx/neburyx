import type pg from 'pg';

/** Records the step of an accepted code; false when that step or a later one was used already, so a code works once. */
export async function acceptTotpStep(database: pg.Pool | pg.PoolClient, userId: string, step: number): Promise<boolean> {
  const result = await database.query('UPDATE local_credentials SET totp_last_step = $2 WHERE user_id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)', [userId, step]);
  return result.rowCount === 1;
}
