import { MAX_STABLE_ID_BYTES, type UnreferencedHit } from '@neburyx/contracts';

/** Why a row was left out of the result; a row is never repaired or invented. */
export const DROP_REASONS = ['not-mapped', 'ambiguous-type', 'no-stable-id', 'end-not-shown', 'end-missing', 'no-mapping-row', 'stable-id-over-bound'] as const;
export type DropReason = (typeof DROP_REASONS)[number];

/** The rows left out, by reason. A derived relationship the redact stage drops is not counted here: nothing of what is hidden from a person is counted for them. */
export type Dropped = Record<'not-mapped' | 'ambiguous-type' | 'no-stable-id', number> & Partial<Record<'end-not-shown' | 'end-missing' | 'no-mapping-row' | 'stable-id-over-bound', number>>;

export const anyDropped = (dropped: Dropped): boolean => Object.values(dropped).some((count) => count > 0);

export const noDrops = (): Dropped => ({ 'not-mapped': 0, 'ambiguous-type': 0, 'no-stable-id': 0 });

const REASON_TEXT: Readonly<Record<DropReason, string>> = {
  'not-mapped': "because they are not part of this source's mapping",
  'ambiguous-type': 'because their labels match more than one entity type',
  'no-stable-id': 'because they have no usable stable ID',
  'end-not-shown': 'because one of their ends was left out',
  'end-missing': 'because one of their ends was not in the result',
  'no-mapping-row': "because no relationship of the mapping joins their ends' entity types in that direction",
  'stable-id-over-bound': `because their stable ID is longer than the product limit of ${MAX_STABLE_ID_BYTES} bytes`,
};

type ListedReason = UnreferencedHit['reason'];

const LISTED_TEXT: Readonly<Record<ListedReason, string>> = { 'no-stable-id': 'no usable stable ID', 'stable-id-over-bound': `a stable ID longer than the product limit of ${MAX_STABLE_ID_BYTES} bytes` };

const listed = (reason: ListedReason, count: number): string[] =>
  count === 0 ? [] : [`${count} ${count === 1 ? 'row has' : 'rows have'} ${LISTED_TEXT[reason]}, so ${count === 1 ? 'it is' : 'they are'} listed and cannot be opened or added.`];

/**
 * One fixed sentence for each reason that occurred; a count and no value, label or ID. `unreferenced` are the rows of a reason that are not left out but listed as unreferenced hits, which have a sentence
 * of their own: a number counts hits with no usable stable ID, a list gives each hit with its reason.
 */
export function warningsOf(dropped: Dropped, unreferenced: number | readonly Pick<UnreferencedHit, 'reason'>[] = 0): string[] {
  const listedOf = (reason: ListedReason): number => (typeof unreferenced === 'number' ? (reason === 'no-stable-id' ? unreferenced : 0) : unreferenced.filter((hit) => hit.reason === reason).length);
  return DROP_REASONS.flatMap((reason) => {
    const count = (dropped[reason] ?? 0) - (reason === 'no-stable-id' || reason === 'stable-id-over-bound' ? listedOf(reason) : 0);
    if (count <= 0) return [];
    return [`${count} ${count === 1 ? 'row was' : 'rows were'} left out ${REASON_TEXT[reason]}.`];
  }).concat(listed('no-stable-id', listedOf('no-stable-id')), listed('stable-id-over-bound', listedOf('stable-id-over-bound')));
}
