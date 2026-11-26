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
  inspect: 'Inspect →',
  inspectColumn: 'Inspect',
  masked: 'masked',
  noTime: '—',
} as const;

export const toggleText = (count: number): string => `Table · ${formatNumber(count)}`;
export const entitiesTab = (count: number): string => `Entities ${formatNumber(count)}`;
export const relationshipsTab = (count: number): string => `Relationships ${formatNumber(count)}`;
export const inspectName = (title: string): string => `Inspect ${title}, not available yet`;
