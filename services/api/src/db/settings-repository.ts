import type pg from 'pg';
import { RETENTION_DEFAULTS } from '../mapping/retention.js';
import { AUDIT_RETENTION_KEY, DEFAULT_AUDIT_RETENTION_DAYS, SETTING_CHANGES_LIMIT, EXPORT_RETENTION_KEY, DELETED_RETENTION_KEY, SETTING_KEYS, SETTING_VALUE_SCHEMAS, auditRetentionValueSchema, auditTransaction, commitTransaction, dayRetentionValueSchema, type AuditTransaction, type DayRetentionKey, type SettingChange, type SettingKey, THREAD_RETENTION_KEY, threadRetentionValueSchema, type ThreadRetention } from '@neburyx/contracts';

interface SavedSetting {
  readonly version: number;
  readonly value: boolean;
}

export type SavedSettings = Partial<Record<SettingKey, SavedSetting>>;

export interface SettingsStore {
  /** The newest saved value of each key that has one. A row whose value the key does not allow rejects the whole read. */
  readSettings(): Promise<SavedSettings>;
  /** The newest saved audit retention, `undefined` when none was saved. It reads that key alone, and rejects on a value that is not allowed. */
  readSavedRetention(): Promise<{ readonly version: number; readonly days: number } | undefined>;
  /** The newest saved days of an export or deletion retention, `undefined` when none was saved. It rejects on a value that is not allowed. */
  readSavedDays(key: DayRetentionKey, on?: AuditTransaction): Promise<{ readonly version: number; readonly days: number } | undefined>;
  /** The newest saved rule for the assistant's chats, `undefined` when none was saved. It rejects on a value that is not allowed. */
  readSavedThreadRetention(on?: AuditTransaction): Promise<{ readonly version: number; readonly rule: ThreadRetention } | undefined>;
  /** The newest changes of all keys, newest first. */
  readSettingChanges(): Promise<readonly SettingChange[]>;
  /** Adds the next version of a key, when `expectedVersion` is its version now and the value differs. One transaction holds the row and what `beforeCommit` writes: if that rejects, no row is kept. */
  writeSetting(write: SettingWrite): Promise<SettingWriteOutcome>;
}

type ConsoleKey = SettingKey | typeof AUDIT_RETENTION_KEY | typeof EXPORT_RETENTION_KEY | typeof DELETED_RETENTION_KEY | typeof THREAD_RETENTION_KEY;

interface SettingWrite {
  readonly key: ConsoleKey;
  readonly value: boolean | number | ThreadRetention;
  readonly expectedVersion: number;
  readonly userId: string;
  readonly beforeCommit: (change: { readonly from: boolean | number | ThreadRetention; readonly version: number }, transaction: AuditTransaction) => Promise<void>;
}

/** `stale`: the key has another version by now. `unchanged`: the value asked for is the one in force, so nothing is written. */
type SettingWriteOutcome = 'saved' | 'unchanged' | 'stale';

interface ChangeRow {
  readonly key: ConsoleKey;
  readonly version: number;
  readonly value: unknown;
  readonly previous: unknown;
  readonly updated_at: Date;
  readonly display_name: string | null;
}

/** The keys that hold a number of days: what a saved value of each may be, and what it is before it is first changed. */
const NUMBERS = {
  [AUDIT_RETENTION_KEY]: { schema: auditRetentionValueSchema, unsaved: DEFAULT_AUDIT_RETENTION_DAYS },
  [EXPORT_RETENTION_KEY]: { schema: dayRetentionValueSchema, unsaved: RETENTION_DEFAULTS.exportsDays },
  [DELETED_RETENTION_KEY]: { schema: dayRetentionValueSchema, unsaved: RETENTION_DEFAULTS.deletedInvestigationsDays },
} as const;

const isNumberKey = (key: ConsoleKey): key is keyof typeof NUMBERS => Object.hasOwn(NUMBERS, key);
const valueSchemaOf = (key: ConsoleKey) => (key === THREAD_RETENTION_KEY ? threadRetentionValueSchema : isNumberKey(key) ? NUMBERS[key].schema : SETTING_VALUE_SCHEMAS[key]);
/** What a key is before it is first changed: every switch is on, and chats are cleared. */
const unsavedOf = (key: ConsoleKey): boolean | number | ThreadRetention => (key === THREAD_RETENTION_KEY ? 'clear' : isNumberKey(key) ? NUMBERS[key].unsaved : true);

/** A change as the list shows it, or nothing for a retention change that cannot be read: it is left out, never shown with a made-up value. A switch row that cannot be read rejects the list. */
function changeOf(row: ChangeRow): readonly SettingChange[] {
  const before = row.previous === null ? unsavedOf(row.key) : row.previous;
  const entry = { version: row.version, by: row.display_name, at: row.updated_at.toISOString() };
  if (isNumberKey(row.key) || row.key === THREAD_RETENTION_KEY) {
    // only the first change was made from the default: nothing before a later one is a value that cannot be read
    if (row.previous === null && row.version !== 2) return [];
    const from = valueSchemaOf(row.key).safeParse(before);
    const to = valueSchemaOf(row.key).safeParse(row.value);
    return from.success && to.success ? [{ ...entry, key: row.key, from: from.data, to: to.data } as SettingChange] : [];
  }
  return [{ ...entry, key: row.key, from: SETTING_VALUE_SCHEMAS[row.key].parse(before), to: SETTING_VALUE_SCHEMAS[row.key].parse(row.value) }];
}

async function write(client: pg.PoolClient, { key, value, expectedVersion, userId, beforeCommit }: SettingWrite): Promise<SettingWriteOutcome> {
  // a close reads the chat rule under the shared lock of this key, so a change of it and a close never cross
  if (key === THREAD_RETENTION_KEY) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
  const held = await client.query<{ version: number; value: unknown }>('SELECT version, value FROM settings WHERE key = $1 ORDER BY version DESC LIMIT 1', [key]);
  const [newest] = held.rows;
  if ((newest?.version ?? 1) !== expectedVersion) return 'stale';
  const from = newest === undefined ? unsavedOf(key) : valueSchemaOf(key).parse(newest.value);
  if (from === value) return 'unchanged';
  const version = expectedVersion + 1;
  // another change of the same version waits here for this transaction and then adds nothing
  const added = await client.query('INSERT INTO settings (key, version, value, updated_by) VALUES ($1, $2, $3::jsonb, $4) ON CONFLICT (key, version) DO NOTHING', [key, version, JSON.stringify(value), userId]);
  if (added.rowCount !== 1) return 'stale';
  const audited = auditTransaction((text, values) => client.query(text, values === undefined ? undefined : [...values]));
  await beforeCommit({ from, version }, audited.transaction);
  await commitTransaction(client);
  audited.committed('COMMIT');
  return 'saved';
}

export function createSettingsStore(pool: pg.Pool): SettingsStore {
  return {
    async writeSetting(change) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const outcome = await write(client, change);
        if (outcome !== 'saved') await client.query('ROLLBACK');
        return outcome;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async readSettings() {
      const result = await pool.query<{ key: SettingKey; version: number; value: unknown }>(
        'SELECT DISTINCT ON (key) key, version, value FROM settings WHERE key = ANY($1) ORDER BY key, version DESC',
        [SETTING_KEYS],
      );
      return Object.fromEntries(result.rows.map((row) => [row.key, { version: row.version, value: SETTING_VALUE_SCHEMAS[row.key].parse(row.value) }]));
    },
    async readSavedRetention() {
      const result = await pool.query<{ version: number; value: unknown }>('SELECT version, value FROM settings WHERE key = $1 ORDER BY version DESC LIMIT 1', [AUDIT_RETENTION_KEY]);
      const [newest] = result.rows;
      return newest === undefined ? undefined : { version: newest.version, days: auditRetentionValueSchema.parse(newest.value) };
    },
    async readSavedDays(key, on) {
      // `on` is the transaction of the write that uses the days, so that write needs no second connection
      const result = (await (on ?? pool).query('SELECT version, value FROM settings WHERE key = $1 ORDER BY version DESC LIMIT 1', [key])) as { rows: { version: number; value: unknown }[] };
      const [newest] = result.rows;
      return newest === undefined ? undefined : { version: newest.version, days: dayRetentionValueSchema.parse(newest.value) };
    },
    async readSavedThreadRetention(on) {
      const result = (await (on ?? pool).query('SELECT version, value FROM settings WHERE key = $1 ORDER BY version DESC LIMIT 1', [THREAD_RETENTION_KEY])) as { rows: { version: number; value: unknown }[] };
      const [newest] = result.rows;
      return newest === undefined ? undefined : { version: newest.version, rule: threadRetentionValueSchema.parse(newest.value) };
    },
    async readSettingChanges() {
      const result = await pool.query<ChangeRow>(
        `SELECT changed.key, changed.version, changed.value, earlier.value AS previous, changed.updated_at, users.display_name
         FROM settings AS changed
         LEFT JOIN settings AS earlier ON earlier.key = changed.key AND earlier.version = changed.version - 1
         LEFT JOIN users ON users.id = changed.updated_by
         WHERE changed.key = ANY($1)
         ORDER BY changed.updated_at DESC, changed.version DESC
         LIMIT $2`,
        [[...SETTING_KEYS, AUDIT_RETENTION_KEY, EXPORT_RETENTION_KEY, DELETED_RETENTION_KEY, THREAD_RETENTION_KEY], SETTING_CHANGES_LIMIT],
      );
      return result.rows.flatMap(changeOf);
    },
  };
}
