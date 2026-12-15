import type pg from 'pg';
import type { SignInThrottle } from '../sign-in-limits/throttle.js';

/** The command runs in a process of its own, so what it unlocked is read from the database before the limits are asked. */
export function heedingUnlock(throttle: SignInThrottle, pool: () => pg.Pool): SignInThrottle {
  const heed = async (): Promise<void> => {
    const found = await pool().query<{ at: string | null }>('SELECT (extract(epoch FROM c.throttle_cleared_at) * 1000000)::bigint::text AS at FROM users u JOIN local_credentials c ON c.user_id = u.id WHERE u.break_glass');
    const at = found.rows[0]?.at;
    throttle.forgetBreakGlass(typeof at === 'string' ? Number(at) : undefined);
  };
  return {
    admit: (attempt) => throttle.admit(attempt),
    forgetBreakGlass: (unlockedAt) => throttle.forgetBreakGlass(unlockedAt),
    admitBreakGlass: async (attempt) => {
      await heed();
      return throttle.admitBreakGlass(attempt);
    },
    admitBreakGlassChange: async (userId) => {
      await heed();
      return throttle.admitBreakGlassChange(userId);
    },
    breakGlassEpoch: async () => {
      await heed();
      return throttle.breakGlassEpoch();
    },
    countBreakGlassFailure: async (since) => {
      await heed();
      return throttle.countBreakGlassFailure(since);
    },
  };
}
