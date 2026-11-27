import { PILL_FONT } from './fonts.js';
import { ACCENT_SURFACE, CARD_HEIGHT, CARD_WIDTH, DERIVED_COLOR } from './look.js';

const PIXEL_DENSITY = 2;
const HALF = 2;
const PILL_ONE_LINE = 18;
const PILL_LINE = 14;
const PILL_RADIUS = 9;
const PILL_PADDING = 8;
/** How far above the card's bottom edge the pill starts. */
const PILL_RISE = 9;
const RING_WIDTH = 1.5;
const RING_RADIUS = 20;
/** The ring's reach beyond the card, which clears the second outline, and its least distance from the pill. */
const RING_REACH = 12;
const RING_BELOW = 14;
const RING_CLEAR = 4;

/** An image and the box it takes, from the top left corner of its card. */
export interface CardImage {
  readonly uri: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type PillPainter = (lines: readonly string[]) => CardImage;

/** Draws the pill of a card on a canvas that is not on the page, so that its words are in the page's own face, centred on the card's bottom edge. */
export const paintPill: PillPainter = (lines) => {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('a canvas cannot be drawn on here');
  context.font = PILL_FONT;
  const width = Math.ceil(Math.max(...lines.map((line) => context.measureText(line).width))) + PILL_PADDING * HALF;
  const height = PILL_ONE_LINE + PILL_LINE * (lines.length - 1);
  canvas.width = width * PIXEL_DENSITY;
  canvas.height = height * PIXEL_DENSITY;
  context.scale(PIXEL_DENSITY, PIXEL_DENSITY);
  context.fillStyle = ACCENT_SURFACE;
  context.strokeStyle = DERIVED_COLOR;
  context.lineWidth = 1;
  context.beginPath();
  context.roundRect(0.5, 0.5, width - 1, height - 1, PILL_RADIUS);
  context.fill();
  context.stroke();
  context.font = PILL_FONT;
  context.fillStyle = DERIVED_COLOR;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  lines.forEach((line, at) => context.fillText(line, width / HALF, PILL_ONE_LINE / HALF + PILL_LINE * at));
  return { uri: canvas.toDataURL('image/png'), x: (CARD_WIDTH - width) / HALF, y: CARD_HEIGHT - PILL_RISE, width, height };
};

/** The ring of the keyboard walk on a card: outside the card's second outline, and clear of its pill. */
export function cardRing(pill: CardImage | undefined): CardImage {
  const reach = Math.max(RING_REACH, pill === undefined ? 0 : RING_CLEAR - pill.x);
  const bottom = Math.max(CARD_HEIGHT + RING_BELOW, pill === undefined ? 0 : pill.y + pill.height + RING_CLEAR);
  const width = CARD_WIDTH + reach * HALF;
  const height = bottom + RING_REACH;
  const inset = RING_WIDTH / HALF;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect x="${inset}" y="${inset}" width="${width - RING_WIDTH}" height="${height - RING_WIDTH}" rx="${RING_RADIUS}" fill="none" stroke="${DERIVED_COLOR}" stroke-width="${RING_WIDTH}"/></svg>`;
  return { uri: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`, x: -reach, y: -RING_REACH, width, height };
}
