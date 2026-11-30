import type { Count } from '@neburyx/contracts';
import { formatNumber, noRowsByShowOnlyLine } from '../workspace/scope-text.js';
import type { Causes } from './empty-causes.js';
import type { SortDirection } from '../state/presentation-state.js';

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
  noEvidencePanel: 'The evidence panel is not offered for this relationship.',
  dismiss: 'Dismiss ×',
  dismissName: 'Dismiss the note',
  showRelationships: 'Show relationships',
  showAll: 'Show all relationships ×',
  showAllName: 'Show all relationships',
  inspectItem: 'Inspect',
  copyId: 'Copy ID',
  copyIds: 'Copy IDs',
  enterHint: '↵',
  unnamedEntity: 'The entity',
  dismissGoneName: 'Dismiss the note about the entity',
} as const;

export const selectedCount = (selected: number): string => `${formatNumber(selected)} selected`;

/** The tab strip's status while items are selected; `notListed` counts the selected items the active tab has no row for. */
export function selectionStatus(selected: number, notListed: number): string {
  const said = selectedCount(selected);
  return notListed === 0 ? said : `${said} · ${formatNumber(notListed)} not listed`;
}

/** What is announced when the selection goes from `before` to `after`; `nameOf` knows the items the table lists. */
export function selectionChange(before: ReadonlySet<string>, after: ReadonlySet<string>, nameOf: (key: string) => string | undefined): string {
  if (after.size === 0) return 'Selection cleared.';
  const added = [...after].filter((key) => !before.has(key));
  const removed = [...before].filter((key) => !after.has(key));
  const count = `${formatNumber(after.size)} selected.`;
  const only = (keys: readonly string[]): string | undefined => (keys.length === 1 && keys[0] !== undefined ? nameOf(keys[0]) : undefined);
  const chosen = only(added);
  if (chosen !== undefined) return `${chosen} selected. ${count}`;
  const dropped = added.length === 0 ? only(removed) : undefined;
  return dropped === undefined ? count : `${dropped} removed from the selection. ${count}`;
}

export type Items = 'entity' | 'relationship';

export function noRowsSentence(items: Items, causes: Causes): string {
  const count = [causes.filtered, causes.focus, causes.hidden > 0, causes.step].filter(Boolean).length;
  if (count !== 1) return `No rows: every loaded ${items} is hidden or filtered out on the canvas.`;
  if (causes.step) return noRowsByShowOnlyLine(items);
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

export const inspectName = (title: string): string => `Inspect ${title}`;

export const showRelationshipsOf = (name: string): string => `Show relationships of ${name}`;
export const openInEntities = (name: string): string => `Open ${name} in Entities`;
export const endMark = (end: 'From' | 'To'): string => ` (${end})`;
export const openEnd = (name: string, end: 'From' | 'To'): string => `Open ${name}${endMark(end)}`;

/** A sentence around a name, which a bar draws apart so that it can cut the name and nothing else. */
interface AroundName {
  readonly before: string;
  readonly after: string;
}

const loadedRelationships = (total: number): string => `loaded relationship${total === 1 ? '' : 's'}`;
const listedOf = (listed: number, total: number): string => `${formatNumber(listed)} of ${formatNumber(total)} ${loadedRelationships(total)}`;

/** The bar over the relationships of one entity. */
export const drillBar = (listed: number, total: number): { readonly title: AroundName; readonly back: AroundName } => ({
  title: { before: 'Relationships of ', after: ` · ${listedOf(listed, total)}` },
  back: { before: '← Back to ', after: ' in Entities' },
});

/** What a screen reader calls the way back, without the arrow that is drawn. */
export const backName = (name: string): string => `Back to ${name} in Entities`;

export const drilledAnnouncement = (name: string, listed: number, total: number): string => `Relationships of ${name}: ${listedOf(listed, total)}.`;

/** The bar after the entity of the narrowing stopped being shown; `total` is what the table lists again. */
export function goneBar(total: number): AroundName {
  if (total === 0) return { before: '', after: ' is no longer shown, so the table is no longer narrowed to it.' };
  const listed = total === 1 ? 'the 1' : `all ${formatNumber(total)}`;
  return { before: '', after: ` is no longer shown, so the table lists ${listed} ${loadedRelationships(total)} again.` };
}

export const allListed = (total: number): string => `${total === 1 ? 'The 1' : `All ${formatNumber(total)}`} ${loadedRelationships(total)} listed.`;
export const noRelationshipOf = (name: string): string => `No loaded relationship of ${name} is shown.`;

/** What the table's own status says when the sort of a tab changes. */
export const sortedAnnouncement = (column: string, direction: SortDirection | undefined): string => (direction === undefined ? 'Sort removed. Rows are in loaded order.' : `Sorted by ${column}, ${direction}.`);

const DROP_REASONS = { off: 'the column was turned off', gone: 'no loaded item has the column', masked: 'its values are masked' } as const;

/** What the status says when a sort is dropped because its column was turned off, left the tab or became masked. */
export const sortDroppedAnnouncement = (column: string, reason: keyof typeof DROP_REASONS): string => `Sort by ${column} removed: ${DROP_REASONS[reason]}.`;
