const RAISED = 'data-zoom-raised';
const WATCHED = '.region-toggles, .region-zoom-controls';
const PANELS = '.panel-layer > .floating-panel';
/** The room the toggles and the zoom controls need between them to stand on one line. */
const SIDE_BY_SIDE = 8;
/** The room the zoom controls keep from a panel they stand beside. */
const BESIDE_PANEL = 16;

interface Span {
  readonly left: number;
  readonly right: number;
}

interface Box extends Span {
  readonly top: number;
  readonly bottom: number;
}

/** Whether the zoom controls have to stand above the toggles' line, because open panels leave the two no room side by side. */
export const zoomMustRise = (toggles: Span, zoom: Span): boolean => zoom.left < toggles.right + SIDE_BY_SIDE && toggles.left < zoom.right;

/** Where the right edge of the zoom controls stands, `home` being their own box in the corner: there when no right-hand panel covers them, otherwise 16 px left of the panels that would, moving on past any panel that covers that place too. */
export function zoomRightBeside(home: Box, panels: readonly Box[]): number {
  const width = home.right - home.left;
  let right = home.right;
  for (;;) {
    const covering = panels.filter((panel) => panel.top < home.bottom && home.top < panel.bottom && panel.left < right && right - width < panel.right);
    if (covering.length === 0) return right;
    right = Math.min(...covering.map((panel) => panel.left)) - BESIDE_PANEL;
  }
}

const boxOf = (element: Element): Box => {
  const box = element.getBoundingClientRect();
  return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
};

/**
 * Keeps the zoom controls clear of the right-hand panels and of the toggles, by measuring them: in their corner while no panel covers it, otherwise 16 px left of the panels
 * that would, and above the toggles' line wherever the two then have no room side by side, whether or not the table is open. Measures again when a panel opens, closes, moves or
 * changes size, and when the region or the toggles do. Returns the function that stops it.
 */
export function keepZoomClear(zoom: HTMLElement): () => void {
  const region = zoom.parentElement;
  if (region === null) return () => undefined;
  const rightPanels = (): Box[] =>
    [...region.querySelectorAll<HTMLElement>(PANELS)]
      .filter((panel) => panel.style.right !== '')
      .map(boxOf)
      .filter((box) => box.right > box.left && box.bottom > box.top);
  const measure = (): void => {
    // measured from their own corner, not from where they were put last time
    zoom.style.removeProperty('right');
    region.removeAttribute(RAISED);
    const home = boxOf(zoom);
    if (home.right <= home.left) return;
    const panels = rightPanels();
    let right = zoomRightBeside(home, panels);
    const toggles = region.querySelector('.region-toggles')?.getBoundingClientRect();
    if (toggles !== undefined && toggles.width > 0 && zoomMustRise(toggles, { left: right - (home.right - home.left), right })) {
      region.setAttribute(RAISED, '');
      const raised = boxOf(zoom);
      right = zoomRightBeside(raised, panels);
    }
    if (right !== home.right) zoom.style.setProperty('right', `${region.getBoundingClientRect().right - right}px`);
  };
  const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
  const watch = (): void => {
    sizes?.disconnect();
    changes.disconnect();
    sizes?.observe(region);
    changes.observe(region, { childList: true, attributes: true, attributeFilter: ['style', 'data-panels-left', 'data-panels-right'] });
    for (const element of region.querySelectorAll(WATCHED)) sizes?.observe(element);
    const layer = region.querySelector(':scope > .panel-layer');
    if (layer !== null) changes.observe(layer, { childList: true });
    for (const panel of region.querySelectorAll(PANELS)) {
      sizes?.observe(panel);
      changes.observe(panel, { attributes: true, attributeFilter: ['style'] });
    }
  };
  const changes = new MutationObserver((records) => {
    if (records.some((record) => record.type === 'childList')) watch();
    measure();
  });
  watch();
  measure();
  return () => {
    changes.disconnect();
    sizes?.disconnect();
    region.removeAttribute(RAISED);
    zoom.style.removeProperty('right');
  };
}
