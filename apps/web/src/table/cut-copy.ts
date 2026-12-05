import { bytesText } from '../cut/cut-label.js';

export const CUT_MARK = 'Cut';
export const CUT_TIP_BODY = 'The cell shows the start only. Hover or focus a Cut mark to read this.';

/** The band that stands over the cut values of a sorted column. */
export const cutBand = (count: number): string => `Cut values · ${count} · exact · not compared with each other or with whole values`;

/** The count the table header adds while cut values are held. */
export const withCutValue = (count: number): string => `${count} with a cut value`;

export const leftOutCell = (limit: number): string => `Left out · over ${bytesText(limit)}`;
