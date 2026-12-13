import { z } from 'zod';
import type { LockoutSettings } from '../lockout/lockout.js';
import type { SignInLimits } from './throttle.js';

const whole = (min: number, max: number, fallback: number) => z.number().int().min(min).max(max).default(fallback);

const lockoutSchema = z.strictObject({ attempts: whole(3, 100, 10), minutes: whole(1, 1440, 15) });
const limitsSchema = z.strictObject({ per_name: whole(1, 100, 5), per_address: whole(1, 1000, 5), total: whole(10, 10_000, 300) });

export type ThrottlingSettings =
  | { readonly ok: true; readonly lockout: LockoutSettings; readonly limits: SignInLimits }
  | { readonly ok: false; readonly keys: readonly string[] };

const keysOf = (block: string, error: z.ZodError | undefined): readonly string[] => (error?.issues ?? []).map((issue) => (issue.path.length === 0 ? block : `${block}.${issue.path.join('.')}`));

/** Reads the `auth.lockout` and `auth.sign_in_limits` blocks; a failure names the keys and never a value. */
export function parseThrottlingSettings(lockout: unknown, limits: unknown): ThrottlingSettings {
  const locking = lockoutSchema.safeParse(lockout ?? {});
  const limiting = limitsSchema.safeParse(limits ?? {});
  if (locking.success && limiting.success) {
    return { ok: true, lockout: locking.data, limits: { perName: limiting.data.per_name, perAddress: limiting.data.per_address, total: limiting.data.total } };
  }
  return { ok: false, keys: [...new Set([...keysOf('auth.lockout', locking.error), ...keysOf('auth.sign_in_limits', limiting.error)])] };
}
