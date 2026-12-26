import type { SourceSummary } from '@neburyx/contracts';
import { isKeyed, type SourceModel } from '../mapping/model.js';

export function mappingSummaryOf(source: SourceModel): NonNullable<SourceSummary['mappingSummary']> {
  return { entityTypes: source.entities.length, relationshipTypes: source.relationships.length, derivedRules: source.derived.length, ...(source.entities.some(isKeyed) ? { keyedEntityTypes: source.entities.filter(isKeyed).length } : {}) };
}
