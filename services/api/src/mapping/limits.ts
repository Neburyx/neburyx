import { adminLimitKeys, type AdminLimit, type SavedLimits, type SourceLimitsStore } from '@neburyx/contracts';
import { PRODUCT_CEILINGS } from './budgets.js';
import type { SourceModel } from './model.js';

/** What the saved limits of the sources answered: the newest version of each that has one, or that they could not be read. */
export type SavedRead = ReadonlyMap<string, SavedLimits> | 'unavailable';

/** With no member there are no saved limits. With one that has no store, or a read that fails, nothing can be said about what is in force. */
export async function readSavedLimits(member: (() => SourceLimitsStore | undefined) | undefined, sourceIds: readonly string[], onFailure: () => void): Promise<SavedRead> {
  if (member === undefined) return new Map();
  try {
    const store = member();
    if (store !== undefined) return await store.current(sourceIds);
  } catch {
    // said below
  }
  onFailure();
  return 'unavailable';
}

/** Each limit of a source as it is in force, with where it comes from and what bounds it: the lowest of the product ceiling, the value the mapping file sets and the newest saved value, and the default only where neither of the two says anything. */
export function resolvedLimits(source: SourceModel, saved?: SavedLimits): AdminLimit[] {
  const declared = new Set(source.declaredLimits);
  return adminLimitKeys.map((key) => {
    const mappingCeiling = declared.has(key) ? source.budgets[key] : null;
    // the threshold has no ceiling of the product, but a count is bounded by the file's or the default, which a saved value may only lower
    const productCeiling = key === 'heavyOpThreshold' && mappingCeiling === null ? source.budgets.heavyOpThreshold : PRODUCT_CEILINGS[key];
    const bounds = { key, productCeiling, mappingCeiling };
    if (saved === undefined) return { ...bounds, value: source.budgets[key], origin: mappingCeiling === null ? 'default' : 'mapping' };
    const value = Math.min(saved.values[key], mappingCeiling ?? Infinity, productCeiling ?? Infinity);
    // a default that bounds the threshold is named as the default, not as a ceiling of the product
    const bound = key === 'heavyOpThreshold' ? 'default' : 'ceiling';
    return { ...bounds, value, origin: value === saved.values[key] ? 'saved' : value === mappingCeiling ? 'mapping' : bound };
  });
}

/** What the reads of a request are held to. The saved threshold only warns and asks first, so a count stays bounded by the file's: `budgets.heavyOpThreshold` is that bound, and `warningThreshold` the saved one. */
export function requestLimits(source: SourceModel, saved?: SavedLimits): { readonly budgets: SourceModel['budgets']; readonly warningThreshold: number } {
  const inForce = effectiveBudgets(source, saved);
  return { budgets: { ...inForce, heavyOpThreshold: source.budgets.heavyOpThreshold }, warningThreshold: inForce.heavyOpThreshold };
}

/** The budgets a source is held to: the one answer for every place that states them. */
export function effectiveBudgets(source: SourceModel, saved?: SavedLimits): SourceModel['budgets'] {
  const budgets = { ...source.budgets, ...Object.fromEntries(resolvedLimits(source, saved).map(({ key, value }) => [key, value])) };
  return { ...budgets, defaultPage: Math.min(budgets.defaultPage, budgets.maxPage) };
}
