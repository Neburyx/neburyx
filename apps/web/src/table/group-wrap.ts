import { useEffect, useState } from 'react';
import { DETAIL_FONT } from '../canvas/fonts.js';

/** Where a group row's summary lines start, from the frames: beside the name at x 412 from 1100 px, under the name at x 32 below it; 16 px kept clear at the right. */
const WIDE_LEFT = 412;
const NARROW_LEFT = 32;
const RIGHT = 16;

const SEPARATOR = ' · ';
const TRAILING = ' ·';

export type Measure = (text: string) => number;

/** The width a group row's summary lines may take in a view `viewWidth` wide. */
export const summaryWidth = (viewWidth: number, narrow: boolean): number => viewWidth - (narrow ? NARROW_LEFT : WIDE_LEFT) - RIGHT;

/**
 * One summary line as it is drawn: its parts, split only at " · ", packed into lines no wider than `width`, each line but the last ending in " ·". A part wider than the width
 * stands on a line of its own, never cut, so a number is never cut.
 */
export function wrapLine(line: string, width: number, measure: Measure): readonly string[] {
  if (measure(line) <= width) return [line];
  const drawn: string[] = [];
  const parts = line.split(SEPARATOR);
  let held = '';
  parts.forEach((part, at) => {
    const joined = held === '' ? part : `${held}${SEPARATOR}${part}`;
    // a line that more parts follow ends in " ·", which must fit too
    const tail = at === parts.length - 1 ? '' : TRAILING;
    if (held !== '' && measure(`${joined}${tail}`) > width) {
      drawn.push(`${held}${TRAILING}`);
      held = part;
    } else held = joined;
  });
  drawn.push(held);
  return drawn;
}

/** A group row's summary lines as drawn: each wrapped at " · " to the width, or as they are where nothing measures them. */
export function wrapSummaries(lines: readonly string[], width: number, measure: Measure | undefined): readonly string[] {
  if (measure === undefined || width <= 0) return lines;
  return lines.flatMap((line) => wrapLine(line, width, measure));
}

let context: CanvasRenderingContext2D | null = null;

const measureDetail: Measure = (text) => {
  // a context the page could not give is asked for again at the next measure
  context ??= document.createElement('canvas').getContext('2d');
  if (context === null) return 0;
  context.font = DETAIL_FONT;
  return context.measureText(text).width;
};

/** How the summary lines' text is measured, once its face has loaded: a measure taken in a fallback face would wrap at the wrong places. */
export function useTextMeasure(): Measure | undefined {
  const fonts = typeof document === 'undefined' ? undefined : document.fonts;
  const [ready, setReady] = useState(() => fonts === undefined || fonts.check(DETAIL_FONT));
  useEffect(() => {
    if (ready || fonts === undefined) return undefined;
    let live = true;
    void fonts.load(DETAIL_FONT).then(() => {
      if (live) setReady(true);
    });
    return () => {
      live = false;
    };
  }, [ready, fonts]);
  return ready ? measureDetail : undefined;
}
