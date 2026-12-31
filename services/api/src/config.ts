import { isIP } from 'node:net';
import { isAbsolute, resolve } from 'node:path';
import { MAX_AUDIT_RETENTION_DAYS, MIN_AUDIT_RETENTION_DAYS, parseAuditRetentionDays, threadRetentionValueSchema } from '@neburyx/contracts';
import { z } from 'zod';
import { MAX_READINESS_LIMIT_MS, MIN_READINESS_LIMIT_MS, parseReadinessLimit } from './health/readiness.js';
import { AUDIT_BATCH_ROWS_BOUNDS, AUDIT_BATCH_WAIT_BOUNDS, AUDIT_QUEUE_SIZE_BOUNDS, AUDIT_RETRY_LIMIT_BOUNDS, AUDIT_RETRY_WAIT_BOUNDS, AUDIT_SINK_NAMES, AUDIT_WRITE_TIMEOUT_BOUNDS, parseAuditNumber, parseAuditSinks } from './audit/settings.js';
import { MAX_CONNECT_TIMEOUT_MS, MIN_CONNECT_TIMEOUT_MS, parseConnectTimeout } from './db/connect-timeout.js';

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8080;

const MAX_PORT = 65535;

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;

function isValidHost(host: string): boolean {
  if (isIP(host) !== 0) return true;
  if (/^[\d.]+$/.test(host)) return false;
  return HOSTNAME.test(host);
}

const keys = {
  host: 'NEBURYX_HOST',
  port: 'NEBURYX_PORT',
  webRoot: 'NEBURYX_WEB_ROOT',
  databaseUrl: 'DATABASE_URL',
  mappingPath: 'NEBURYX_CONFIG',
  cursorKey: 'NEBURYX_CURSOR_KEY',
  exportDirectory: 'NEBURYX_EXPORT_DIR',
  watchlistsFolder: 'NEBURYX_WATCHLISTS_FOLDER',
  lookupConfig: 'NEBURYX_LOOKUP_CONFIG',
  connectTimeoutMs: 'NEBURYX_DATABASE_CONNECT_TIMEOUT_MS',
  readinessLimitMs: 'NEBURYX_READINESS_LIMIT_MS',
  dev: 'NEBURYX_DEV',
  auditQueueSize: 'NEBURYX_AUDIT_QUEUE_SIZE',
  auditRetryLimit: 'NEBURYX_AUDIT_RETRY_LIMIT',
  auditRetryWaitMs: 'NEBURYX_AUDIT_RETRY_WAIT_MS',
  auditWriteTimeoutMs: 'NEBURYX_AUDIT_WRITE_TIMEOUT_MS',
  auditBatchWaitMs: 'NEBURYX_AUDIT_BATCH_WAIT_MS',
  auditBatchRows: 'NEBURYX_AUDIT_BATCH_ROWS',
  auditSinks: 'NEBURYX_AUDIT_SINKS',
  // a literal: the check against .env.example reads the names from this object
  auditRetentionDays: 'NEBURYX_AUDIT_RETENTION_DAYS',
  assistantThreadRetention: 'NEBURYX_ASSISTANT_THREAD_RETENTION',
} as const;

function isPostgresUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) return false;
    for (const part of [url.username, url.password, url.hostname, url.pathname]) decodeURIComponent(part);
    return true;
  } catch {
    return false;
  }
}

const MIN_CURSOR_KEY_BYTES = 32;

/** Standard base64, padding optional, with no second spelling, that holds at least 32 bytes. */
function decodeCursorKey(value: string): Buffer | undefined {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return undefined;
  const bytes = Buffer.from(value, 'base64');
  const canonical = bytes.toString('base64');
  // exactly the padded text of those bytes, or the same text with no padding at all
  if (value !== canonical && value !== canonical.replace(/=+$/, '')) return undefined;
  return bytes.length >= MIN_CURSOR_KEY_BYTES ? bytes : undefined;
}

/** Where export files are kept when the setting is absent; the image creates it. */
export const DEFAULT_EXPORT_DIRECTORY = '/data/exports';

const configSchema = z.object({
  host: z.string().min(1).refine(isValidHost),
  port: z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(MAX_PORT)),
  webRoot: z.string().min(1).transform((path) => resolve(path)),
  databaseUrl: z.string().refine(isPostgresUrl),
  mappingPath: z.string().min(1).transform((path) => resolve(path)).optional(),
  exportDirectory: z.string().refine((path) => isAbsolute(path)),
  /** The operator's watchlists folder; absent or empty, no list is offered. Its fitness is checked at start, where the problem is named. */
  watchlistsFolder: z.string().min(1).optional(),
  /** The operator's outside lookup file; absent or empty, no destination exists and nothing can be sent. Read once at start, where a fault is named. */
  lookupConfig: z.string().min(1).optional(),
  /** The limit on opening one connection to the application database, the name lookup included. */
  connectTimeoutMs: z.number().int().min(MIN_CONNECT_TIMEOUT_MS).max(MAX_CONNECT_TIMEOUT_MS),
  /** How long `/readyz` waits for its check of the database. */
  readinessLimitMs: z.number().int().min(MIN_READINESS_LIMIT_MS).max(MAX_READINESS_LIMIT_MS),
  /** Dev mode: the mapping file is read again when it is saved. Only `1` turns it on; unset or empty leaves it off. */
  dev: z.boolean(),
  /** How many audit events one sink's queue holds before it drops new ones. */
  auditQueueSize: z.number().int().min(AUDIT_QUEUE_SIZE_BOUNDS.min).max(AUDIT_QUEUE_SIZE_BOUNDS.max),
  /** How many times a failed audit write is tried again. */
  auditRetryLimit: z.number().int().min(AUDIT_RETRY_LIMIT_BOUNDS.min).max(AUDIT_RETRY_LIMIT_BOUNDS.max),
  /** The wait before the first retry of an audit write, doubled for each later one. */
  auditRetryWaitMs: z.number().int().min(AUDIT_RETRY_WAIT_BOUNDS.min).max(AUDIT_RETRY_WAIT_BOUNDS.max),
  /** Where ordinary audit events go: the built-in store, JSON lines on standard output, or both. */
  auditSinks: z.array(z.enum(AUDIT_SINK_NAMES)).min(1),
  /** How long one attempt to write an audit event may take. */
  auditWriteTimeoutMs: z.number().int().min(AUDIT_WRITE_TIMEOUT_BOUNDS.min).max(AUDIT_WRITE_TIMEOUT_BOUNDS.max),
  /** How long the store holds the events of reads to write them as one group. */
  auditBatchWaitMs: z.number().int().min(AUDIT_BATCH_WAIT_BOUNDS.min).max(AUDIT_BATCH_WAIT_BOUNDS.max),
  /** The most events in one grouped write. */
  auditBatchRows: z.number().int().min(AUDIT_BATCH_ROWS_BOUNDS.min).max(AUDIT_BATCH_ROWS_BOUNDS.max),
  /** How many days an audit month and a pattern event are kept before the daily tasks remove them. */
  auditRetentionDays: z.number().int().min(MIN_AUDIT_RETENTION_DAYS).max(MAX_AUDIT_RETENTION_DAYS),
  /** The variable is set: its days are in force and the console's saved value is not used. */
  auditRetentionPinned: z.boolean(),
  /** Set when the deployment pins what a close does with the assistant's chats; read whatever the AI switches say, because a close needs it. */
  assistantThreadRetention: threadRetentionValueSchema.optional(),
  /** The key that signs page cursors; absent, the API makes one of its own for the process. */
  cursorKey: z
    .string()
    .transform((value, context) => {
      const key = decodeCursorKey(value);
      if (key === undefined) context.addIssue({ code: 'custom', message: 'not a cursor key' });
      return key ?? Buffer.alloc(0);
    })
    .optional(),
});

export type Config = z.infer<typeof configSchema>;

export class ConfigError extends Error {
  readonly keys: readonly string[];

  constructor(failedKeys: readonly string[]) {
    super(`invalid configuration: ${failedKeys.join(', ')}`);
    this.keys = failedKeys;
  }
}

/** `1` is dev mode, unset and empty are not; any other value is not a setting and is refused, so a typo never leaves the reload off or on by guess. */
function parseDev(value: string | undefined): boolean | undefined {
  if (value === undefined || value === '') return false;
  return value === '1' ? true : undefined;
}

/** `close` clears, as before there was a choice; unset and empty leave the choice to the console; anything else is refused. */
function parseThreadRetention(value: string | undefined): string | undefined {
  if (value === undefined || value === '') return undefined;
  return value === 'close' ? 'clear' : value === 'keep' ? 'keep' : 'invalid';
}

export function parseConfig(
  env: Readonly<Record<string, string | undefined>>,
  defaults: { readonly webRoot: string; readonly exportDirectory?: string },
): Config {
  const result = configSchema.safeParse({
    host: env[keys.host] ?? DEFAULT_HOST,
    port: env[keys.port] ?? String(DEFAULT_PORT),
    webRoot: env[keys.webRoot] ?? defaults.webRoot,
    databaseUrl: env[keys.databaseUrl],
    mappingPath: env[keys.mappingPath],
    cursorKey: env[keys.cursorKey],
    exportDirectory: env[keys.exportDirectory] ?? defaults.exportDirectory ?? DEFAULT_EXPORT_DIRECTORY,
    watchlistsFolder: env[keys.watchlistsFolder] === '' ? undefined : env[keys.watchlistsFolder],
    lookupConfig: env[keys.lookupConfig] === '' ? undefined : env[keys.lookupConfig],
    connectTimeoutMs: parseConnectTimeout(env[keys.connectTimeoutMs]),
    readinessLimitMs: parseReadinessLimit(env[keys.readinessLimitMs]),
    dev: parseDev(env[keys.dev]),
    auditQueueSize: parseAuditNumber(env[keys.auditQueueSize], AUDIT_QUEUE_SIZE_BOUNDS),
    auditRetryLimit: parseAuditNumber(env[keys.auditRetryLimit], AUDIT_RETRY_LIMIT_BOUNDS),
    auditRetryWaitMs: parseAuditNumber(env[keys.auditRetryWaitMs], AUDIT_RETRY_WAIT_BOUNDS),
    auditWriteTimeoutMs: parseAuditNumber(env[keys.auditWriteTimeoutMs], AUDIT_WRITE_TIMEOUT_BOUNDS),
    auditBatchWaitMs: parseAuditNumber(env[keys.auditBatchWaitMs], AUDIT_BATCH_WAIT_BOUNDS),
    auditBatchRows: parseAuditNumber(env[keys.auditBatchRows], AUDIT_BATCH_ROWS_BOUNDS),
    auditSinks: parseAuditSinks(env[keys.auditSinks]),
    auditRetentionDays: parseAuditRetentionDays(env[keys.auditRetentionDays]),
    auditRetentionPinned: (env[keys.auditRetentionDays] ?? '') !== '',
    assistantThreadRetention: parseThreadRetention(env[keys.assistantThreadRetention]),
  });
  if (result.success) return result.data;

  const failed = result.error.issues.flatMap((issue) => {
    const field = issue.path[0];
    return field === 'host' || field === 'port' || field === 'webRoot' || field === 'databaseUrl' || field === 'mappingPath' || field === 'cursorKey' || field === 'exportDirectory' || field === 'connectTimeoutMs' || field === 'readinessLimitMs' || field === 'dev' || field === 'auditQueueSize' || field === 'auditRetryLimit' || field === 'auditRetryWaitMs' || field === 'auditWriteTimeoutMs' || field === 'auditBatchWaitMs' || field === 'auditBatchRows' || field === 'auditSinks' || field === 'auditRetentionDays' || field === 'assistantThreadRetention' ? [keys[field]] : [];
  });
  throw new ConfigError([...new Set(failed)]);
}

const commandConfigSchema = configSchema.pick({ databaseUrl: true, mappingPath: true });

export type CommandConfig = z.infer<typeof commandConfigSchema>;

/** The settings a command that talks to the database and reads the mapping needs; the server's host, port and web folder do not matter to it. */
export function parseCommandConfig(env: Readonly<Record<string, string | undefined>>): CommandConfig {
  const result = commandConfigSchema.safeParse({ databaseUrl: env[keys.databaseUrl], mappingPath: env[keys.mappingPath] });
  if (result.success) return result.data;
  const failed = result.error.issues.flatMap((issue) => (issue.path[0] === 'databaseUrl' || issue.path[0] === 'mappingPath' ? [keys[issue.path[0]]] : []));
  throw new ConfigError([...new Set(failed)]);
}

const keyedCommandConfigSchema = configSchema.pick({ databaseUrl: true, mappingPath: true, cursorKey: true });

/** As `parseCommandConfig`, for a command that also hashes with the application's own key. */
export function parseKeyedCommandConfig(env: Readonly<Record<string, string | undefined>>): z.infer<typeof keyedCommandConfigSchema> {
  const result = keyedCommandConfigSchema.safeParse({ databaseUrl: env[keys.databaseUrl], mappingPath: env[keys.mappingPath], cursorKey: env[keys.cursorKey] });
  if (result.success) return result.data;
  const failed = result.error.issues.flatMap((issue) => (issue.path[0] === 'databaseUrl' || issue.path[0] === 'mappingPath' || issue.path[0] === 'cursorKey' ? [keys[issue.path[0]]] : []));
  throw new ConfigError([...new Set(failed)]);
}
