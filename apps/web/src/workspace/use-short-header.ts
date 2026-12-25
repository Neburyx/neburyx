import { useLayoutEffect, type RefObject } from 'react';
import { cuts } from '../cut/cut-text.js';

/** The texts of the identity that end in an ellipsis when the row has no room for them. */
const IDENTITY_TEXTS = '.header-title-text, .header-reference-text, .header-pill-note';

/** Whether the status of the source is not whole: its name cut, or a state that says something is wrong gone to the row that is not shown. */
function isSourceShort(line: Element): boolean {
  // a line at its own greatest width cuts a long name however much room the row has
  const name = line.querySelector('.source-status-name-text');
  if (name !== null && line.getBoundingClientRect().width < Number.parseFloat(getComputedStyle(line).maxWidth) - 0.5 && cuts(name)) return true;
  const place = line.querySelector('.source-status-place');
  const state = line.querySelector('.source-status-state:not(.source-status-connected)');
  return place !== null && state !== null && state.getBoundingClientRect().top > place.getBoundingClientRect().top + 0.5;
}

function isShort(bar: HTMLElement): boolean {
  if ([...bar.querySelectorAll(IDENTITY_TEXTS)].some(cuts)) return true;
  const line = bar.querySelector('.header-source');
  if (line !== null && isSourceShort(line)) return true;
  const edge = bar.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(bar).paddingRight);
  return [...bar.querySelectorAll('.header-actions > :not(.visually-hidden)')].some((action) => action.getBoundingClientRect().right > edge + 0.5);
}

/** Marks the header with `data-short` while the name, the reference, a status or an action does not fit beside everything else in its row. */
export function useShortHeader(header: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const bar = header.current;
    if (bar === null || typeof ResizeObserver === 'undefined') return undefined;
    const measure = (): void => {
      // measured with everything in the row, as only that says whether it all fits; nothing is painted in between
      delete bar.dataset['short'];
      if (isShort(bar)) bar.dataset['short'] = '';
    };
    const sizes = new ResizeObserver(measure);
    sizes.observe(bar);
    // not the attributes, one of which the measure writes
    const changes = new MutationObserver(measure);
    changes.observe(bar, { childList: true, characterData: true, subtree: true });
    // a face fetched when a text first needs it, as the reference's is, changes that text's width after it was measured
    const fonts = 'fonts' in document ? document.fonts : undefined;
    fonts?.addEventListener('loadingdone', measure);
    measure();
    return () => {
      sizes.disconnect();
      changes.disconnect();
      fonts?.removeEventListener('loadingdone', measure);
    };
  }, [header]);
}
