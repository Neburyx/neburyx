import { z } from 'zod';

const IDLE_MINUTES = { min: 5, max: 720, default: 30 };
const ABSOLUTE_HOURS = { max: 168, default: 12 };
const MINUTES_PER_HOUR = 60;

export interface SessionLimits {
  readonly idleMs: number;
  readonly absoluteMs: number;
}

export type SessionSettings = { readonly ok: true; readonly limits: SessionLimits } | { readonly ok: false; readonly keys: readonly string[] };

const schema = z
  .strictObject({
    idle_minutes: z.number().int().min(IDLE_MINUTES.min).max(IDLE_MINUTES.max).default(IDLE_MINUTES.default),
    absolute_hours: z.number().int().max(ABSOLUTE_HOURS.max).default(ABSOLUTE_HOURS.default),
  })
  .refine((value) => value.absolute_hours * MINUTES_PER_HOUR >= value.idle_minutes, { path: ['absolute_hours'] });

/** Reads the `auth.session` block; a failure names the keys and never a value. */
export function parseSessionSettings(input: unknown): SessionSettings {
  const result = schema.safeParse(input ?? {});
  if (result.success) return { ok: true, limits: { idleMs: result.data.idle_minutes * 60_000, absoluteMs: result.data.absolute_hours * MINUTES_PER_HOUR * 60_000 } };
  const keys = result.error.issues.map((issue) => (issue.path.length === 0 ? 'auth.session' : `auth.session.${issue.path.join('.')}`));
  return { ok: false, keys: [...new Set(keys)] };
}
