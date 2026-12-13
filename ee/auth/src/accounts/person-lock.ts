import type pg from 'pg';

export interface LockedPerson {
  readonly status: 'active' | 'disabled';
  readonly break_glass: boolean;
}

/** Takes the person's row and reads it as it is now: what committed while this waited is seen. Held to the end of the caller's transaction. */
export async function lockPerson(client: pg.PoolClient, userId: string): Promise<LockedPerson | undefined> {
  const held = await client.query<LockedPerson>('SELECT status, break_glass FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
  return held.rows[0];
}
