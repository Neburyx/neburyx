import { formatNumber } from '../workspace/scope-text.js';

export const GROUP_COPY = {
  title: 'Group by',
  none: 'None',
  type: 'Type',
  relationship: 'Relationship',
  maskedNote: 'Properties with masked values are not offered.',
  expandedMark: '▾',
  foldedMark: '▸',
  removed: 'Grouping removed.',
} as const;

/** The control's one text, with its chevron as a character. */
export const groupByLabel = (name: string): string => `${GROUP_COPY.title}: ${name}`;

/** A group's count: its listed rows, and, while it is folded, the selected ones it holds. */
export const groupCount = (rows: number, selected: number): string => `${formatNumber(rows)} loaded ${rows === 1 ? 'row' : 'rows'}${selected > 0 ? ` · ${formatNumber(selected)} selected` : ''}`;

const DROP_REASONS = { gone: 'no loaded item has the property', masked: 'its values are masked' } as const;

/** The status's words for a grouping; new copy, with no ui-spec source. */
export const groupedAnnouncement = (name: string, groups: number): string => `Grouped by ${name}, ${formatNumber(groups)} ${groups === 1 ? 'group' : 'groups'}.`;
export const foldedAnnouncement = (group: string, folded: boolean): string => `${group} ${folded ? 'collapsed' : 'expanded'}.`;
export const groupingDroppedAnnouncement = (name: string, reason: keyof typeof DROP_REASONS): string => `Grouping by ${name} removed: ${DROP_REASONS[reason]}.`;
/** The note bar's words when the mask turned on clears a grouping by personal data. */
export const maskClearedGrouping = (name: string): string => `Masking is on, so the grouping by ${name} was cleared.`;
export const openedForSelection = (group: string): string => `${group} opened to show the selection.`;
