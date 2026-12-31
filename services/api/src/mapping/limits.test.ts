import type { AdminLimitKey, SavedLimits, SourceLimitsStore } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { baseSource, fileOf, type Json } from '../testing/mapping.js';
import { effectiveBudgets, readSavedLimits, resolvedLimits } from './limits.js';
import { parseMapping } from './load.js';
import { reloadStep } from './reload.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sourceOf = (overrides: Json = {}) => {
  const [source] = parseMapping(fileOf(baseSource(overrides)), 'neburyx.yaml').sources;
  if (source === undefined) throw new Error('missing synthetic source');
  return source;
};
const limit = (overrides: Json, key: string) => resolvedLimits(sourceOf(overrides)).find((each) => each.key === key);

describe('the limits of a source', () => {
  it('names a default the file does not set as a default, with no ceiling of the source', () => {
    expect(limit({}, 'timeoutMs')).toEqual({ key: 'timeoutMs', value: 5000, origin: 'default', productCeiling: 10_000, mappingCeiling: null });
    expect(limit({}, 'userConcurrency')).toEqual({ key: 'userConcurrency', value: 2, origin: 'default', productCeiling: 8, mappingCeiling: null });
    expect(limit({}, 'heavyOpThreshold')).toEqual({ key: 'heavyOpThreshold', value: 500, origin: 'default', productCeiling: 500, mappingCeiling: null });
  });

  it('names a value the file sets as a ceiling of the source, even when it equals the default', () => {
    expect(limit({ budgets: { timeout_ms: 5000 } }, 'timeoutMs')).toEqual({ key: 'timeoutMs', value: 5000, origin: 'mapping', productCeiling: 10_000, mappingCeiling: 5000 });
    expect(limit({ budgets: { heavy_op_threshold: 9000 } }, 'heavyOpThreshold')).toEqual({ key: 'heavyOpThreshold', value: 9000, origin: 'mapping', productCeiling: null, mappingCeiling: 9000 });
  });

  it('answers the eight limits, and the budgets carry the same values', () => {
    const source = sourceOf({ budgets: { max_page: 20, max_hops: 2 } });
    const limits = resolvedLimits(source);
    expect(limits.map(({ key }) => key)).toEqual(['maxPage', 'maxHops', 'timeoutMs', 'pathResultsCap', 'userConcurrency', 'sourceConcurrency', 'queueWaitMs', 'heavyOpThreshold']);
    const budgets = effectiveBudgets(source);
    for (const { key, value } of limits) expect(budgets[key]).toBe(value);
    expect(budgets.defaultPage).toBe(20);
  });

  it('keeps the configuration hash of a mapping, whatever it sets explicitly to the default', () => {
    const silent = sourceOf();
    const written = sourceOf({ budgets: { timeout_ms: 5000 } });
    expect(silent).not.toHaveProperty('declaredLimits');
    expect(written.configHash).toBe(silent.configHash);
    expect(written.declaredLimits).toEqual(['timeoutMs']);
  });

  it('applies a reload that only writes a default down, so the limit is shown as set', () => {
    const folder = mkdtempSync(join(tmpdir(), 'limits-'));
    try {
      const path = join(folder, 'neburyx.yaml');
      writeFileSync(path, fileOf(baseSource({ budgets: { timeout_ms: 5000 } })));
      const step = reloadStep({ path, held: parseMapping(fileOf(baseSource()), 'held.yaml'), extensionLoaded: true });
      expect(step).toMatchObject({ kind: 'applied', added: [], changed: [], removed: [] });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

const savedLimits = (over: Partial<SavedLimits['values']> = {}): SavedLimits => ({
  version: 3,
  values: { maxPage: 50, maxHops: 4, timeoutMs: 8000, pathResultsCap: 25, userConcurrency: 4, sourceConcurrency: 32, queueWaitMs: 2000, heavyOpThreshold: 500, ...over },
});
const savedLimit = (overrides: Json, key: AdminLimitKey, saved = savedLimits()) => resolvedLimits(sourceOf(overrides), saved).find((each) => each.key === key);

describe('the limits of a source with a saved version', () => {
  it('takes a saved value above a default the file does not set', () => {
    expect(savedLimit({}, 'userConcurrency')).toMatchObject({ value: 4, origin: 'saved', mappingCeiling: null });
    expect(savedLimit({}, 'timeoutMs')).toMatchObject({ value: 8000, origin: 'saved' });
  });

  it('holds a saved value to the value the file sets, and says which is in force', () => {
    expect(savedLimit({ budgets: { timeout_ms: 6000 } }, 'timeoutMs')).toMatchObject({ value: 6000, origin: 'mapping', mappingCeiling: 6000 });
    expect(savedLimit({ budgets: { timeout_ms: 9000 } }, 'timeoutMs')).toMatchObject({ value: 8000, origin: 'saved' });
    expect(savedLimit({ budgets: { timeout_ms: 8000 } }, 'timeoutMs')).toMatchObject({ value: 8000, origin: 'saved' });
  });

  it('holds a saved value to the product ceiling, and the threshold to the count bound of the file or the default', () => {
    expect(savedLimit({}, 'timeoutMs', savedLimits({ timeoutMs: 60_000 }))).toMatchObject({ value: 10_000, origin: 'ceiling' });
    expect(savedLimit({}, 'heavyOpThreshold', savedLimits({ heavyOpThreshold: 90_000 }))).toMatchObject({ value: 500, origin: 'default', productCeiling: 500 });
    expect(savedLimit({}, 'heavyOpThreshold', savedLimits({ heavyOpThreshold: 40 }))).toMatchObject({ value: 40, origin: 'saved' });
    expect(savedLimit({ budgets: { heavy_op_threshold: 100 } }, 'heavyOpThreshold', savedLimits({ heavyOpThreshold: 90_000 }))).toMatchObject({ value: 100, origin: 'mapping', productCeiling: null, mappingCeiling: 100 });
    expect(savedLimit({ budgets: { heavy_op_threshold: 9000 } }, 'heavyOpThreshold', savedLimits({ heavyOpThreshold: 8000 }))).toMatchObject({ value: 8000, origin: 'saved' });
  });

  it('keeps the default page within the page size in force', () => {
    expect(effectiveBudgets(sourceOf(), savedLimits({ maxPage: 10 }))).toMatchObject({ maxPage: 10, defaultPage: 10 });
  });
});

describe('reading the saved limits', () => {
  const failing = () => Promise.reject(new Error('down'));
  const store = (current: SourceLimitsStore['current']): SourceLimitsStore => ({ current, versions: failing, save: failing });

  it('answers none where nothing provides a store, and reports nothing', async () => {
    const report = vi.fn();
    await expect(readSavedLimits(undefined, ['demo'], report)).resolves.toEqual(new Map());
    expect(report).not.toHaveBeenCalled();
  });

  it.each<[string, () => SourceLimitsStore | undefined]>([
    ['there is no store yet', () => undefined],
    ['the read fails', () => store(failing)],
  ])('says they are unavailable when %s', async (_name, member) => {
    const report = vi.fn();
    await expect(readSavedLimits(member, ['demo'], report)).resolves.toBe('unavailable');
    expect(report).toHaveBeenCalledTimes(1);
  });
});
