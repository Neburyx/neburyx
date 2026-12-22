import { z } from 'zod';

export const databaseCheckSchema = z.enum(['ok', 'unreachable']);
export const migrationsCheckSchema = z.enum(['ok', 'pending', 'unknown']);
/** Whether the audit store takes events: `rejecting` when the clock is not after the latest seal or the current month has no partition, `unknown` when the database could not say. */
export const auditAppendCheckSchema = z.enum(['ok', 'rejecting', 'unknown']);

const count = z.number().int().nonnegative();

/** How many configured sources the last ping found reachable, unreachable, or has not yet said anything about. */
export const sourceReachabilitySchema = z.strictObject({ reachable: count, unreachable: count, unknown: count });

/** What this process's audit writers have done since it started: events written, failed after their retries, dropped, and waiting now. They are counters of this process and never decide readiness. */
export const auditCountsSchema = z.strictObject({ written: count, failed: count, dropped: count, queued: count });

/** How many monthly partitions of the audit table are usable (the current UTC month or later), and `low` when fewer than two are. They are information and never decide readiness; both are `null` and `unknown` when the database could not say. */
export const auditPartitionsSchema = z.strictObject({ usable: count.nullable(), status: z.enum(['ok', 'low', 'unknown']) });

/** What the daily removal of old audit months last did: `blocked` with the exact number of months past the retention it could not remove, `ok` with 0, `off` where no sign-in mode is set, `unknown` when there is no recent result (the last two with `null`). It is information and never decides readiness. */
export const auditRetentionSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ok'), blockedMonths: z.literal(0) }),
  z.strictObject({ status: z.literal('blocked'), blockedMonths: count.min(1) }),
  z.strictObject({ status: z.literal('off'), blockedMonths: z.null() }),
  z.strictObject({ status: z.literal('unknown'), blockedMonths: z.null() }),
]);

export const readyResponseSchema = z.strictObject({
  status: z.enum(['ready', 'not_ready']),
  checks: z.strictObject({ database: databaseCheckSchema, migrations: migrationsCheckSchema, auditAppend: auditAppendCheckSchema }),
  sources: sourceReachabilitySchema,
  audit: auditCountsSchema,
  auditPartitions: auditPartitionsSchema,
  auditRetention: auditRetentionSchema,
});

export type ReadyResponse = z.infer<typeof readyResponseSchema>;
export type ReadyChecks = ReadyResponse['checks'];
export type SourceReachability = ReadyResponse['sources'];
export type AuditCounts = ReadyResponse['audit'];
export type AuditPartitions = ReadyResponse['auditPartitions'];
export type AuditRetention = ReadyResponse['auditRetention'];
