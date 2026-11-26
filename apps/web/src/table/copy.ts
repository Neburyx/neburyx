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
  nothingLoaded: 'Nothing is loaded yet.',
  nothingLoadedHint: 'Search for an entity or open a saved view. Rows appear as items load.',
  noRelationship: 'No relationship is shown on the canvas.',
  resetFilters: 'Reset filters',
  leaveFocus: 'Leave focus',
  readingStatus: 'Reading again…',
  failedName: 'Reading again failed',
  tryAgain: 'Try again',
  unknownCount: '…',
} as const;

export type Items = 'entity' | 'relationship';

export function noRowsSentence(items: Items, causes: { readonly filtered: boolean; readonly focus: boolean; readonly hidden: number }): string {
  const count = [causes.filtered, causes.focus, causes.hidden > 0].filter(Boolean).length;
  if (count !== 1) return `No rows: every loaded ${items} is hidden or filtered out on the canvas.`;
  if (causes.filtered) return `No rows: every loaded ${items} is filtered out on the canvas.`;
  if (causes.focus) return `No rows: neighborhood focus leaves no loaded ${items} on the canvas.`;
  return `No rows: every loaded ${items} is hidden on the canvas.`;
}

export const showHidden = (count: number): string => `Show ${formatNumber(count)}`;
export const readingLine = (masking: boolean): string => `Reading again with masking ${masking ? 'on' : 'off'}…`;

/** A count the view cannot vouch for is not written: `…` while it is read again, nothing after the read failed. */
export type Shown = number | 'reading' | 'unread';

const counted = (name: string, count: Shown, separator: string): string => (count === 'unread' ? name : `${name}${separator}${count === 'reading' ? TABLE_COPY.unknownCount : formatNumber(count)}`);

export const toggleText = (count: Shown): string => counted('Table', count, ' · ');
export const entitiesTab = (count: Shown): string => counted('Entities', count, ' ');
export const relationshipsTab = (count: Shown): string => counted('Relationships', count, ' ');
/** An aggregate's origin with the quality of its member count; no number when the count is unknown. */
export function aggregateOrigin(count: Count): string {
  if (count.value === undefined) return 'Aggregate · members';
  const number = formatNumber(count.value);
  const members = count.value === 1 ? 'member' : 'members';
  switch (count.quality) {
    case 'exact':
      return `Aggregate · ${number} ${members} · exact`;
    case 'estimated':
      return `Aggregate · ~ ${number} ${members} (estimated)`;
    case 'lowerBound':
      return `Aggregate · ≥ ${number} ${members} · lower bound`;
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
