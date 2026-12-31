import { describe, expect, it } from 'vitest';
import { baseSource, fileOf, type Json } from '../testing/mapping.js';
import { effectiveBudgets, resolvedLimits } from './limits.js';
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
    expect(limit({}, 'heavyOpThreshold')).toEqual({ key: 'heavyOpThreshold', value: 500, origin: 'default', productCeiling: null, mappingCeiling: null });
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
