import { z } from 'zod';
import { DELETED_RETENTION_KEY, EXPORT_RETENTION_KEY, dayRetentionValueSchema } from './day-retention.js';
import { AUDIT_RETENTION_KEY, auditRetentionValueSchema } from './audit-retention.js';
import { THREAD_RETENTION_KEY, threadRetentionValueSchema } from './thread-retention.js';

/** The AI features a deployment and the console can turn off. */
export type AiFeature = 'ask' | 'summary' | 'assistant';

/** Every setting the console can hold, with the schema of its value: a new key is added here. */
export const SETTING_VALUE_SCHEMAS = {
  'features.ask': z.boolean(),
  'features.summary': z.boolean(),
  'features.assistant': z.boolean(),
} as const;

export type SettingKey = keyof typeof SETTING_VALUE_SCHEMAS;
export const SETTING_KEYS = Object.keys(SETTING_VALUE_SCHEMAS) as readonly SettingKey[];
export const settingKeySchema = z.enum(SETTING_KEYS as readonly [SettingKey, ...SettingKey[]]);

export const settingWriteRequestSchema = z.strictObject({
  value: z.boolean(),
  /** The version the change was made from: 1 while nothing is saved. */
  expectedVersion: z.number().int().positive().max(2147483646),
});
export type SettingWriteRequest = z.infer<typeof settingWriteRequestSchema>;

export const SETTING_CHANGES_LIMIT = 10;

/** Why a setting cannot be used now, the first that applies in this order. */
export const SETTING_BLOCKERS = ['deployment', 'no-provider', 'not-configured', 'console'] as const;
export type SettingBlocker = (typeof SETTING_BLOCKERS)[number];

const version = z.number().int().positive();

export const adminSettingSchema = z.strictObject({
  key: settingKeySchema,
  on: z.boolean(),
  available: z.boolean(),
  reason: z.enum(SETTING_BLOCKERS).nullable(),
  origin: z.enum(['default', 'console', 'deployment']),
  changeable: z.boolean(),
  version,
  saved: z.boolean().nullable(),
});
export type AdminSetting = z.infer<typeof adminSettingSchema>;

const changedBy = { version, by: z.string().nullable(), at: z.iso.datetime() };
export const settingChangeSchema = z.union([
  z.strictObject({ key: settingKeySchema, from: z.boolean(), to: z.boolean(), ...changedBy }),
  z.strictObject({ key: z.literal(AUDIT_RETENTION_KEY), from: auditRetentionValueSchema, to: auditRetentionValueSchema, ...changedBy }),
  z.strictObject({ key: z.literal(EXPORT_RETENTION_KEY), from: dayRetentionValueSchema, to: dayRetentionValueSchema, ...changedBy }),
  z.strictObject({ key: z.literal(DELETED_RETENTION_KEY), from: dayRetentionValueSchema, to: dayRetentionValueSchema, ...changedBy }),
  z.strictObject({ key: z.literal(THREAD_RETENTION_KEY), from: threadRetentionValueSchema, to: threadRetentionValueSchema, ...changedBy }),
]);
export type SettingChange = z.infer<typeof settingChangeSchema>;

/** How long audit events are kept, as the console shows it. */
export const auditRetentionSettingSchema = z.strictObject({
  /** The days in force; `null` when the saved value cannot be read and the deployment sets none. */
  days: auditRetentionValueSchema.nullable(),
  origin: z.enum(['deployment', 'console', 'default']).nullable(),
  /** What is saved here, also while the deployment's value is in force; `null` when nothing is saved or it cannot be read. */
  saved: auditRetentionValueSchema.nullable(),
  savedUnreadable: z.boolean(),
  /** The version a change is made from: 1 while nothing is saved. */
  version: z.number().int().positive(),
  changeable: z.boolean(),
  /** The server's time of this answer, from which the page names the day a shorter value reaches back to. */
  asOf: z.iso.datetime(),
});
export type AuditRetentionSetting = z.infer<typeof auditRetentionSettingSchema>;

export const auditRetentionWriteRequestSchema = z.strictObject({
  value: auditRetentionValueSchema,
  expectedVersion: z.number().int().positive().max(2147483646),
});
export type AuditRetentionWriteRequest = z.infer<typeof auditRetentionWriteRequestSchema>;

/** How long export files are kept, or how long what was deleted can be restored, as the console shows it. */
export const dayRetentionSettingSchema = z.strictObject({
  /** The days in force; `null` when the saved value cannot be read and the mapping file sets none. */
  days: dayRetentionValueSchema.nullable(),
  origin: z.enum(['deployment', 'console', 'default']).nullable(),
  /** What is saved here, also while the mapping file's value is in force; `null` when nothing is saved or it cannot be read. */
  saved: dayRetentionValueSchema.nullable(),
  savedUnreadable: z.boolean(),
  /** The version a change is made from: 1 while nothing is saved. */
  version: z.number().int().positive(),
  changeable: z.boolean(),
});
export type DayRetentionSetting = z.infer<typeof dayRetentionSettingSchema>;

export const dayRetentionWriteRequestSchema = z.strictObject({
  value: dayRetentionValueSchema,
  expectedVersion: z.number().int().positive().max(2147483646),
});
export type DayRetentionWriteRequest = z.infer<typeof dayRetentionWriteRequestSchema>;

/** What a close does with the assistant's chats, as the console shows it. */
export const threadRetentionSettingSchema = z.strictObject({
  /** The rule in force; `null` when the saved value cannot be read and the deployment sets none. */
  rule: threadRetentionValueSchema.nullable(),
  origin: z.enum(['deployment', 'console', 'default']).nullable(),
  /** What is saved here, also while the deployment's value is in force; `null` when nothing is saved or it cannot be read. */
  saved: threadRetentionValueSchema.nullable(),
  savedUnreadable: z.boolean(),
  /** The version a change is made from: 1 while nothing is saved. */
  version: z.number().int().positive(),
  changeable: z.boolean(),
});
export type ThreadRetentionSetting = z.infer<typeof threadRetentionSettingSchema>;

export const threadRetentionWriteRequestSchema = z.strictObject({
  value: threadRetentionValueSchema,
  expectedVersion: z.number().int().positive().max(2147483646),
});
export type ThreadRetentionWriteRequest = z.infer<typeof threadRetentionWriteRequestSchema>;

export const adminSettingsResponseSchema = z.strictObject({
  items: z.array(adminSettingSchema).max(SETTING_KEYS.length),
  retention: auditRetentionSettingSchema,
  exportRetention: dayRetentionSettingSchema,
  deletedRetention: dayRetentionSettingSchema,
  /** Absent where the assistant keeps no chats in this deployment. */
  threadRetention: threadRetentionSettingSchema.optional(),
  changes: z.array(settingChangeSchema).max(SETTING_CHANGES_LIMIT),
});
export type AdminSettingsResponse = z.infer<typeof adminSettingsResponseSchema>;
