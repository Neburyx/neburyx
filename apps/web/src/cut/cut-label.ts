import type { GraphProperty } from '@neburyx/contracts';

type Truncation = NonNullable<GraphProperty['truncated']>;

/** The limit as the label writes it: thousands separated, "byte" for 1. */
export function bytesText(limit: number): string {
  return `${limit.toLocaleString('en-US')} ${limit === 1 ? 'byte' : 'bytes'}`;
}

export const cutLabel = (cut: Truncation): string => `Cut at ${bytesText(cut.limit)}`;
export const titleCutLabel = (cut: Truncation): string => `Title cut at ${bytesText(cut.limit)}`;
export const copyMarker = (cut: Truncation): string => `[cut at ${bytesText(cut.limit)}]`;
export const leftOutLabel = (cut: Truncation): string => `Left out · over ${bytesText(cut.limit)}`;
export const leftOutMarker = (cut: Truncation): string => `[left out: over ${bytesText(cut.limit)}]`;

export const CUT_VALUE_LINE = (cut: Truncation): string => `Only the first ${bytesText(cut.limit)} were read. This is not the whole value.`;
export const LEFT_OUT_LINE = 'This value is over the size limit of this read, so it was not returned.';

/** The gate's cut never adds an ellipsis; the web does, once. */
export const cutText = (text: string): string => `${text}…`;
