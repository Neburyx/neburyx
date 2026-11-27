import { formatNumber } from '../workspace/scope-text.js';

const relationshipsSelected = (count: number): string => `${formatNumber(count)} ${count === 1 ? 'relationship' : 'relationships'} selected`;

/** What a card's pill reads: the selected members of the loaded ones, then the selected relationships between members; no line for none. */
export function pillLines(selected: number, loaded: number, inside: number): readonly string[] {
  return [...(selected === 0 ? [] : [`${formatNumber(selected)} of ${formatNumber(loaded)} selected`]), ...(inside === 0 ? [] : [relationshipsSelected(inside)])];
}

/** The second line of a card's hover tip. */
export function cardDetail(loaded: string, selected: number, inside: number): string {
  return [loaded, ...(selected === 0 ? [] : [`${formatNumber(selected)} selected`]), ...(inside === 0 ? [] : [relationshipsSelected(inside)])].join(' · ');
}

/** What the walk says on a card. */
export function cardSaid(name: string, loaded: string, selected: number, inside: number): string {
  return [name, 'collapsed group', loaded, ...(selected === 0 ? [] : [`${formatNumber(selected)} selected`]), ...(inside === 0 ? [] : [relationshipsSelected(inside)])].join(', ');
}

/** What the walk says when the entity it stood on has gone into a collapsed group. */
export function memberSaid(title: string, group: string, selected: number, loaded: number): string {
  return `${title}, in collapsed group ${group}, ${formatNumber(selected)} of ${formatNumber(loaded)} selected`;
}

/** What the walk says on a line that stands for several relationships. */
export function mergedSaid(type: string, count: number, from: string, to: string, selected: number): string {
  return [type, `${formatNumber(count)} relationships`, `from ${from} to ${to}`, ...(selected === 0 ? [] : [`${formatNumber(selected)} selected`])].join(', ');
}

export const mergedChip = (count: number, selected: number): string => (selected === 0 ? `×${count}` : `×${count} · ${formatNumber(selected)} selected`);

export const selectedInGroups = (count: number): string => `${formatNumber(count)} selected in collapsed groups`;

/** What the walk says when a key selected the relationships a merged line stands for. */
export const lineSelected = (count: number): string => `${formatNumber(count)} relationships selected.`;
