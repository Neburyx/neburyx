import { MAX_STABLE_ID_BYTES, type GraphProperty } from '@neburyx/contracts';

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
/** Under a left-out value in the Properties tab: what the label means for comparing and counting. */
export const LEFT_OUT_WHOLE = 'Left out whole. It is never equal to another value and is never counted as present.';
export const LEFT_OUT_LINE = 'This value is over the size limit of this read, so it was not returned.';

/** The gate's cut never adds an ellipsis; the web does, once. */
export const cutText = (text: string): string => `${text}…`;
/** The cut fact of a title as the screen may draw it: none for a title the gate says it masked (a mask is never labelled as cut, whatever else an answer holds). */
export const cutOf = (display: { readonly truncated?: Truncation | undefined; readonly masked?: true | undefined }): Truncation | undefined => (display.masked === true ? undefined : display.truncated);
/** The label of a title's cut fact for a screen that has already checked there is one (`cutOf`); an empty text when there is none. */
export const titleCutLabelOf = (display: { readonly truncated?: Truncation | undefined; readonly masked?: true | undefined }): string => {
  const cut = cutOf(display);
  return cut === undefined ? '' : titleCutLabel(cut);
};
/** The title of an element as people read it: a title the gate cut ends in "…", so it is never taken for a whole one. */
export const shownTitle = (display: { readonly title: string; readonly truncated?: Truncation | undefined; readonly masked?: true | undefined }): string => (cutOf(display) === undefined || display.title === '' ? display.title : cutText(display.title));
/** `shownTitle` of an element that may be absent. */
export const shownTitleOf = (node: { readonly display: { readonly title: string; readonly truncated?: Truncation | undefined; readonly masked?: true | undefined } } | undefined): string | undefined => (node === undefined ? undefined : shownTitle(node.display));

export const MATCHED_IN_START = (cut: Truncation): string => `Matched in the first ${bytesText(cut.limit)}`;

/** An ID over the product's fixed cap is never a reference: the same chip and sentence wherever it is met. */
export const NO_REFERENCE = 'No reference';
/** The words for an element or a hit the read did not return or a mask holds: never "No reference", which would say a hidden ID was over the cap. */
export const NOT_AVAILABLE = 'Not available';
export const NO_REFERENCE_LINE = `Its ID is longer than ${MAX_STABLE_ID_BYTES} bytes, so it has no reference. It cannot be opened, selected or cited.`;

export const TITLE_CUT_LINE = 'Only the start of this title was read. The canvas shows the start only.';

/** The chip a source row of an answer carries when the element it cites holds a value that was cut. */
/** Under the sources of an answer that cites an element with a cut value: the answer's counts and labels are the read's. */
export const COUNTS_AS_READ = 'Counts and labels in this answer are as the read returned them.';
export const hasCutLabel = (cut: Truncation): string => `Has a value cut at ${bytesText(cut.limit)}`;
