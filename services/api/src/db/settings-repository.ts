import type pg from 'pg';
import { AUDIT_RETENTION_KEY, SETTING_CHANGES_LIMIT, SETTING_KEYS, SETTING_VALUE_SCHEMAS, auditRetentionValueSchema, auditTransaction, commitTransaction, type AuditTransaction, type SettingChange, type SettingKey } from '@neburyx/contracts';

interface SavedSetting {
  readonly version: number;
  readonly value: boolean;
}

export type SavedSettings = Partial<Record<SettingKey, SavedSetting>>;

export interface SettingsStore {
  /** The newest saved value of each key that has one. A row whose value the key does not allow rejects the whole read. */
  readSettings(): Promise<SavedSettings>;
  /** The newest saved audit retention in days, `undefined` when none was saved. It reads that key alone, and rejects on a value that is not allowed. */
  readSavedRetention(): Promise<number | undefined>;
  /** The newest changes of all keys, newest first. */
  readSettingChanges(): Promise<readonly SettingChange[]>;
  /** Adds the next version of a key, when `expectedVersion` is its version now and the value differs. One transaction holds the row and what `beforeCommit` writes: if that rejects, no row is kept. */
  writeSetting(write: SettingWrite): Promise<SettingWriteOutcome>;
}

interface SettingWrite {
  readonly key: SettingKey;
  readonly value: boolean;
  readonly expectedVersion: number;
  readonly userId: string;
  readonly beforeCommit: (change: { readonly from: boolean; readonly version: number }, transaction: AuditTransaction) => Promise<void>;
}

/** `stale`: the key has another version by now. `unchanged`: the value asked for is the one in force, so nothing is written. */
type SettingWriteOutcome = 'saved' | 'unchanged' | 'stale';

interface ChangeRow {
  readonly key: SettingKey;
  readonly version: number;
  readonly value: unknown;
  readonly previous: unknown;
  readonly updated_at: Date;
  readonly display_name: string | null;
}

async function write(client: pg.PoolClient, { key, value, expectedVersion, userId, beforeCommit }: SettingWrite): Promise<SettingWriteOutcome> {
  const held = await client.query<{ version: number; value: unknown }>('SELECT version, value FROM settings WHERE key = $1 ORDER BY version DESC LIMIT 1', [key]);
  const [newest] = held.rows;
  if ((newest?.version ?? 1) !== expectedVersion) return 'stale';
  // every key is on until it is first changed
  const from = newest === undefined ? true : SETTING_VALUE_SCHEMAS[key].parse(newest.value);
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
      const result = await pool.query<{ value: unknown }>('SELECT value FROM settings WHERE key = $1 ORDER BY version DESC LIMIT 1', [AUDIT_RETENTION_KEY]);
      const [newest] = result.rows;
      return newest === undefined ? undefined : auditRetentionValueSchema.parse(newest.value);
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
        [SETTING_KEYS, SETTING_CHANGES_LIMIT],
      );
      return result.rows.map((row) => ({
        key: row.key,
        version: row.version,
        // every key is on until it is first changed
        from: row.previous === null ? true : SETTING_VALUE_SCHEMAS[row.key].parse(row.previous),
        to: SETTING_VALUE_SCHEMAS[row.key].parse(row.value),
        by: row.display_name,
        at: row.updated_at.toISOString(),
      }));
    },
  };
}
