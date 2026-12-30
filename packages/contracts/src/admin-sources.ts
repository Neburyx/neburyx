import { z } from 'zod';
import { sourceSummaryFieldsSchema } from './sources.js';

export const ADMIN_SOURCES_LIMIT = 25;
export const adminSourcesQuerySchema = z.strictObject({ cursor: z.string().min(1).max(2048).optional() });

const endpointSchema = z.strictObject({
  host: z.string().regex(/^[a-zA-Z0-9._-]+$|^\[[a-fA-F0-9:.]+\]$/),
  port: z.number().int().min(1).max(65535),
  tls: z.enum(['off', 'required', 'self-signed']),
});

const storedCheckSchema = z.strictObject({
  at: z.iso.datetime(),
  version: z.string().regex(/^\d+\.\d+(?:\.\d+)?$/).nullable(),
  outcome: z.enum(['pass', 'warn', 'fail']),
  verification: z.enum(['privileges-inspected', 'write-probe', 'writable', 'unknown']),
});

const bound = z.number().int().nonnegative();
const sourceLimitsSchema = z.strictObject({
  maxPage: bound,
  defaultPage: bound,
  maxHops: bound,
  timeoutMs: bound,
  pathResultsCap: bound,
  userConcurrency: bound,
  sourceConcurrency: bound,
  queueWaitMs: bound,
  breakerFailures: bound,
  breakerWindowMs: bound,
  breakerCooldownMs: bound,
  requestsPerMinute: bound,
  heavyOpThreshold: bound,
  maxValueBytes: bound,
  rankedReadMaxNeighbors: bound,
});

/** Administrative metadata is allowed field by field. Ordinary source answers remain independent. */
export const adminSourceSchema = sourceSummaryFieldsSchema
  .pick({ id: true, alias: true, state: true, synthetic: true, mappingSummary: true })
  .extend({
    identity: z.literal('service-principal').nullable(),
    connection: endpointSchema.nullable(),
    secretReference: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).nullable(),
    lastCheck: storedCheckSchema.nullable(),
    limits: sourceLimitsSchema.nullable(),
    users: bound.nullable(),
  });
export type AdminSource = z.infer<typeof adminSourceSchema>;
export const adminSourcesResponseSchema = z.strictObject({ items: z.array(adminSourceSchema).max(ADMIN_SOURCES_LIMIT), nextCursor: z.string().nullable() });
export type AdminSourcesResponse = z.infer<typeof adminSourcesResponseSchema>;
