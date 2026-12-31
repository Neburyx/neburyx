import { DELETED_RETENTION_KEY, EXPORT_RETENTION_KEY } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { MappingModel } from '../mapping/model.js';
import { resolveRetention } from '../mapping/retention.js';
import { dayRetentionOf } from './day-retention.js';

const mappingWith = (raw: Parameters<typeof resolveRetention>[0]): MappingModel => ({ sources: [], styleRules: [], retention: resolveRetention(raw) }) as unknown as MappingModel;
const saved = (days: number | undefined) => ({ readSavedDays: () => Promise.resolve(days === undefined ? undefined : { version: 2, days }) });
const broken = { readSavedDays: () => Promise.reject(new Error('connection text that must not be logged')) };
const quiet = { error: () => undefined };

describe('the days a file or a deletion is kept', () => {
  it('takes the saved value when the file sets none, and the default when nothing was saved', async () => {
    const mapping = mappingWith(undefined);
    await expect(dayRetentionOf({ mapping, store: saved(90), logger: quiet }, EXPORT_RETENTION_KEY)).resolves.toBe(90);
    await expect(dayRetentionOf({ mapping, store: saved(undefined), logger: quiet }, EXPORT_RETENTION_KEY)).resolves.toBe(7);
    await expect(dayRetentionOf({ mapping, store: saved(undefined), logger: quiet }, DELETED_RETENTION_KEY)).resolves.toBe(30);
  });

  it('keeps a key the file sets, at its default value too, without reading a saved one', async () => {
    const mapping = mappingWith({ exports_days: 7 });
    await expect(dayRetentionOf({ mapping, store: broken, logger: quiet }, EXPORT_RETENTION_KEY)).resolves.toBe(7);
    await expect(dayRetentionOf({ mapping, store: saved(90), logger: quiet }, DELETED_RETENTION_KEY)).resolves.toBe(90);
  });

  it('refuses when the saved value cannot be read, and logs no text of the failure', async () => {
    const logged: unknown[] = [];
    const logger = { error: (...args: unknown[]) => void logged.push(args) };
    await expect(dayRetentionOf({ mapping: mappingWith(undefined), store: broken, logger }, DELETED_RETENTION_KEY)).rejects.toMatchObject({ code: 'RETENTION_UNAVAILABLE' });
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged)).not.toContain('connection text');
  });
});
