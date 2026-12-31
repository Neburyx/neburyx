import type pg from 'pg';
import { SETTING_CHANGES_LIMIT, SETTING_KEYS, SETTING_VALUE_SCHEMAS, type SettingChange, type SettingKey } from '@neburyx/contracts';

interface SavedSetting {
  readonly version: number;
  readonly value: boolean;
}

export type SavedSettings = Partial<Record<SettingKey, SavedSetting>>;

export interface SettingsStore {
  /** The newest saved value of each key that has one. A row whose value the key does not allow rejects the whole read. */
  readSettings(): Promise<SavedSettings>;
  /** The newest changes of all keys, newest first. */
  readSettingChanges(): Promise<readonly SettingChange[]>;
}

interface ChangeRow {
  readonly key: SettingKey;
  readonly version: number;
  readonly value: unknown;
  readonly previous: unknown;
  readonly updated_at: Date;
  readonly display_name: string | null;
}

export function createSettingsStore(pool: pg.Pool): SettingsStore {
  return {
    async readSettings() {
      const result = await pool.query<{ key: SettingKey; version: number; value: unknown }>(
        'SELECT DISTINCT ON (key) key, version, value FROM settings WHERE key = ANY($1) ORDER BY key, version DESC',
        [SETTING_KEYS],
      );
      return Object.fromEntries(result.rows.map((row) => [row.key, { version: row.version, value: SETTING_VALUE_SCHEMAS[row.key].parse(row.value) }]));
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
