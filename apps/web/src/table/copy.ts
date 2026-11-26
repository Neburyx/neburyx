import type { Count } from '@neburyx/contracts';
import { formatNumber } from '../workspace/scope-text.js';

export const TABLE_COPY = {
  region: 'Table',
  tabs: 'Table tabs',
  synced: 'Synced with the graph',
  close: 'Close table',
  entity: 'Entity',
  type: 'Type',
  keyProperty: 'Key property',
  lastObserved: 'Last observed (UTC)',
  lastObservedName: 'Last observed (UTC), from loaded relationships',
  relationship: 'Relationship',
  from: 'From',
  to: 'To',
  origin: 'Origin',
  stored: 'Stored',
  originNotStated: 'Origin not stated',
  savedRelationship: 'Saved relationship',
  unmappedRelationship: 'Unmapped relationship',
  inspect: 'Inspect →',
  inspectColumn: 'Inspect',
  masked: 'masked',
  noTime: '—',
} as const;

export const toggleText = (count: number): string => `Table · ${formatNumber(count)}`;
export const entitiesTab = (count: number): string => `Entities ${formatNumber(count)}`;
export const relationshipsTab = (count: number): string => `Relationships ${formatNumber(count)}`;
/** An aggregate's origin with the quality of its member count; no number when the count is unknown. */
export function aggregateOrigin(count: Count): string {
  if (count.value === undefined) return 'Aggregate · members';
  const number = formatNumber(count.value);
  switch (count.quality) {
    case 'exact':
      return `Aggregate · ${number} members · exact`;
    case 'estimated':
      return `Aggregate · ~ ${number} members (estimated)`;
    case 'lowerBound':
      return `Aggregate · ≥ ${number} members · lower bound`;
    case 'unknown':
      return 'Aggregate · members';
    default: {
      const unreachable: never = count.quality;
      return unreachable;
    }
  }
}

export const derivedOrigin = (rule: { readonly ruleId: string; readonly ruleVersion: number } | undefined): string => (rule === undefined ? 'Rule-derived' : `Rule-derived · ${rule.ruleId} v${rule.ruleVersion}`);

export const inspectName = (title: string): string => `Inspect ${title}, not available yet`;
