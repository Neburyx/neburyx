import { adminLimitKeys, type AdminLimit } from '@neburyx/contracts';
import { PRODUCT_CEILINGS } from './budgets.js';
import type { SourceModel } from './model.js';

/** Each limit of a source as it is in force, with where it comes from and what bounds it. */
export function resolvedLimits(source: SourceModel): AdminLimit[] {
  const declared = new Set(source.declaredLimits);
  return adminLimitKeys.map((key) => ({
    key,
    value: source.budgets[key],
    origin: declared.has(key) ? 'mapping' : 'default',
    productCeiling: PRODUCT_CEILINGS[key],
    mappingCeiling: declared.has(key) ? source.budgets[key] : null,
  }));
}

/** The budgets a source is held to: the one answer for every place that states them. */
export function effectiveBudgets(source: SourceModel): SourceModel['budgets'] {
  return { ...source.budgets, ...Object.fromEntries(resolvedLimits(source).map(({ key, value }) => [key, value])) };
}
