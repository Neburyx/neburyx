import type { IconKey, StyleTone } from '@neburyx/contracts';
import cytoscape, { type Core, type EdgeSingular, type NodeSingular, type StylesheetJson } from 'cytoscape';
import { withStandIns } from '../dev/drawing-inspection.js';
import type { PointerTool, Position, Viewport } from '../state/presentation-state.js';
import { CAPTION_HEIGHT, CAPTION_TOP, CAPTION_WIDTH } from './caption-layout.js';
import { paintCaption, type CaptionPainter } from './caption-painter.js';
import { glyphUri } from './glyphs.js';
import { pinBadgeUri } from './pin-badge.js';
import { styleBadgeUri } from './style-badge.js';
import type { StyleLook } from './style-look.js';
import { createHoverTip, type HoverTip } from './hover-tip.js';
import { STYLE_BADGE_SIZE, STYLE_COLOR_OUTLINE_WIDTH, STYLE_LARGER_FACTOR, STYLE_TONE_COLORS, CAPTION_COLOR, CARD_BADGE_OFFSET, CARD_BADGE_SIZE, CARD_GLYPH_INSET, CARD_FONT_SIZE, CARD_HEIGHT, CARD_STACK_OPACITY, CARD_STACK_PADDING, CARD_WIDTH, ACCENT_SURFACE, AGGREGATE_WIDTH, CAPTION_KNOCKOUT, ARROW_GAP, CAPTION_MIN_ZOOM, ARROW_SHAPE, DASH_PATTERN, DERIVED_COLOR, DOT_PATTERN, NOTE_COLOR, EDGE_COLOR, EDGE_WIDTH, FIT_PADDING, FOCUS_RING_GAP, FOCUS_RING_WIDTH, GLYPH_COLOR, GLYPH_SIZE, LABEL_FILL, LABEL_FONT_SIZE, NODE_DIAMETER, NODE_FILL, NODE_OUTER_DIAMETER, NODE_OUTLINE, NODE_OUTLINE_WIDTH, PIN_BADGE_SIZE, PILL_FILL, PILL_OUTLINE_WIDTH, SELECTED_HALO_OPACITY, SELECTED_HALO_PADDING, SELECTED_LINE_EXTRA, SELECTED_OUTLINE_WIDTH, TIP_GAP } from './look.js';
import type { RelationshipLook } from './relationship-look.js';
import { createBoxGesture, type BoxOverlay } from './box-gesture.js';
import { createBoxOverlay } from './box-overlay.js';
import { fitViewport, type Size } from './fit.js';
import { followSize } from './follow-size.js';
import { groupBadgeUri } from './group-badge.js';
import { cardRing, paintPill, type CardImage, type PillPainter } from './card-marks.js';
import { pillLines } from '../groups/group-words.js';
import { suppressNativeMenu } from './native-menu.js';
import { detectPlatform, type Platform } from '../workspace/key-spec.js';
import { modifierOf } from './selection-gestures.js';
import { ZOOM_MAX, ZOOM_MIN } from './zoom.js';
import type { CanvasRenderer, DrawnCounts, Inspection, Scene, SceneEntity } from './scene.js';
import { snapshotScale, SnapshotUnavailable, type SnapshotBounds } from './snapshot.js';

// Entities are not selected by the library: clicks and boxes are reported and decided by the caller. An entity is grabbed only while the scene says it may be dragged.
const POINTER = { userPanningEnabled: true, userZoomingEnabled: true, boxSelectionEnabled: false, autoungrabify: false, autounselectify: true };

const CAPTION_BUDGET_MS = 4;
const NOTE_GAP = 6;
const SNAPSHOT_SETTLE_FRAMES = 2;
// the data flags that draw a selection, a focus or the walk's ring; a picture shows none of them
const MARKS = ['selected', 'focused', 'touched', 'ringed'] as const;
/** Setting the class is cheap, but drawing an entity again after its style changed costs about half a millisecond, so hiding the captions of a few hundred entities in one frame would be a long frame (233 ms at 4x for 120 entities); it is done this many entities at a time over the next frames. */
const FAR_ENTITIES_PER_FRAME = 10;

const sameKeys = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((key) => b.has(key));

interface CaptionJob {
  readonly id: string;
  readonly key: string;
  readonly iconKey: IconKey;
  readonly line1: string;
  readonly line2: string;
  readonly pinned: boolean;
  readonly style?: StyleLook;
}

const CARD_BOUNDS = 48;
const isCardImage = (value: unknown): value is CardImage => typeof value === 'object' && value !== null && 'x' in value && 'width' in value && 'height' in value;
const edgeData = (look: RelationshipLook) => ({ held: look.holdsSelected === true, aggregate: look.aggregate, single: look.single === true, origin: look.origin, label: look.label ?? '', badge: look.badge ?? '', touched: look.touched === true, tip: look.tip ?? '' });


// Cytoscape keeps the object it is given as the node's position and writes to it, so every position is copied in.
/** A clear image that holds the caption's place in the list until the caption is painted, so the pin badge keeps its own place and size. */
const NO_CAPTION = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/**
 * The places and sizes of the images of a node, by slot: the glyph, the caption, the pin badge and the badge of a style rule. A badge sits on the disc's edge, at 45 degrees to the upper right of the centre; the pin
 * badge takes the lower right when the node has a style badge as well. A node a rule enlarges has every size and place scaled with its diameter, the caption hanging as far below the disc as it grows.
 */
function slotsOf(scale: number, lowerPin: boolean) {
  const diameter = NODE_DIAMETER * scale;
  const rim = (Math.SQRT1_2 * (diameter + NODE_OUTLINE_WIDTH)) / 2;
  const rimX = diameter / 2 + rim;
  return {
    width: diameter,
    height: diameter,
    'background-width': [`${GLYPH_SIZE * scale}px`, `${CAPTION_WIDTH}px`, `${PIN_BADGE_SIZE}px`, `${STYLE_BADGE_SIZE}px`],
    'background-height': [`${GLYPH_SIZE * scale}px`, `${CAPTION_HEIGHT}px`, `${PIN_BADGE_SIZE}px`, `${STYLE_BADGE_SIZE}px`],
    'background-position-x': ['50%', '50%', `${rimX - PIN_BADGE_SIZE / 2}px`, `${rimX - STYLE_BADGE_SIZE / 2}px`],
    'background-position-y': ['50%', `${CAPTION_TOP + (diameter - NODE_DIAMETER)}px`, `${diameter / 2 + (lowerPin ? rim : -rim) - PIN_BADGE_SIZE / 2}px`, `${diameter / 2 - rim - STYLE_BADGE_SIZE / 2}px`],
  };
}

const SLOT_KEEPS = {
  'background-fit': ['none', 'none', 'none', 'none'],
  'background-repeat': ['no-repeat', 'no-repeat', 'no-repeat', 'no-repeat'],
  'background-image-containment': ['inside', 'over', 'over', 'over'],
  'background-clip': ['node', 'none', 'none', 'none'],
};

export const STYLE: StylesheetJson = [
  {
    selector: 'node',
    style: {
      'background-color': NODE_FILL,
      'border-width': NODE_OUTLINE_WIDTH,
      'border-color': NODE_OUTLINE,
      // the glyph sits inside the disc and the caption hangs below it, so the second image is drawn over the node, not clipped to it
      ...slotsOf(1, false),
      ...SLOT_KEEPS,
      'bounds-expansion': CAPTION_WIDTH / 2,
      'overlay-opacity': 0,
      'z-index': 10,
      'z-index-compare': 'manual',
    },
  },
  // The look a style rule gives a node; they come before the selection's rules, which draw over them.
  { selector: 'node[?larger]', style: slotsOf(STYLE_LARGER_FACTOR, false) },
  { selector: 'node[?lowerPin]', style: slotsOf(1, true) },
  { selector: 'node[?larger][?lowerPin]', style: slotsOf(STYLE_LARGER_FACTOR, true) },
  ...(Object.entries(STYLE_TONE_COLORS) as [keyof typeof STYLE_TONE_COLORS, string][]).map(([tone, color]) => ({ selector: `node[styleColor = "${tone}"]`, style: { 'border-color': color, 'border-width': STYLE_COLOR_OUTLINE_WIDTH } })),
  {
    selector: 'edge',
    style: {
      width: EDGE_WIDTH,
      'line-color': EDGE_COLOR,
      'line-style': 'solid',
      'curve-style': 'bezier',
      'target-arrow-shape': ARROW_SHAPE,
      'target-distance-from-node': ARROW_GAP,
      'target-arrow-color': EDGE_COLOR,
      label: 'data(label)',
      color: DERIVED_COLOR,
      'font-family': 'Inter, system-ui, sans-serif',
      'font-weight': 500,
      'font-size': LABEL_FONT_SIZE,
      'text-rotation': 'none',
      'text-background-color': LABEL_FILL,
      'text-background-opacity': 1,
      'text-background-padding': '3px',
      'overlay-opacity': 0,
      'z-index': 5,
      'z-index-compare': 'manual',
    },
  },
  {
    selector: 'edge[origin = "derived"]',
    style: { 'line-color': DERIVED_COLOR, 'line-style': 'dashed', 'line-dash-pattern': DASH_PATTERN, 'target-arrow-shape': 'none' },
  },
  // An aggregate node stands for neighbors that are not loaded: a dashed outline, joined by a thin dashed line without an arrow.
  { selector: 'node[?remainder]', style: { 'border-style': 'dashed' } },
  // The card of a collapsed group: a rounded box with its name and count inside, a second outline behind it and a corner badge (the image set for the node).
  {
    selector: 'node[?group]',
    style: {
      shape: 'round-rectangle',
      width: CARD_WIDTH,
      height: CARD_HEIGHT,
      'border-style': 'solid',
      'border-width': SELECTED_OUTLINE_WIDTH,
      'border-color': DERIVED_COLOR,
      label: 'data(caption)',
      'text-wrap': 'wrap',
      'text-valign': 'center',
      'text-halign': 'center',
      'text-margin-x': (CARD_GLYPH_INSET + GLYPH_SIZE) / 2,
      'font-family': 'Inter, system-ui, sans-serif',
      'font-size': CARD_FONT_SIZE,
      color: CAPTION_COLOR,
      'underlay-color': DERIVED_COLOR,
      'underlay-opacity': CARD_STACK_OPACITY,
      'underlay-padding': CARD_STACK_PADDING,
      'underlay-shape': 'round-rectangle',
      // room for the pill below a card and the walk's ring around it, so that a repaint covers them
      'bounds-expansion': CARD_BOUNDS,
    },
  },
  // The note another window's selection puts under an entity, below its caption: hidden with the captions when the canvas is zoomed out, on a clear fill so that no relationship line runs through its words.
  {
    selector: 'node[note != ""]',
    style: {
      label: 'data(note)',
      'text-wrap': 'none',
      'text-valign': 'bottom',
      'text-halign': 'center',
      'text-margin-y': CAPTION_TOP + CAPTION_HEIGHT - NODE_DIAMETER + NOTE_GAP,
      'font-family': 'Inter, system-ui, sans-serif',
      'font-size': LABEL_FONT_SIZE,
      'font-weight': 400,
      color: NOTE_COLOR,
      'text-background-color': CAPTION_KNOCKOUT,
      'text-background-opacity': 1,
      'text-background-padding': '2px',
    },
  },
  { selector: 'edge[?remainder]', style: { width: 1, 'line-style': 'dashed', 'line-dash-pattern': DASH_PATTERN, 'target-arrow-shape': 'none' } },
  { selector: 'edge[origin = "unknown"]', style: { 'line-style': 'dotted', 'line-dash-pattern': DOT_PATTERN } },
  {
    selector: 'node[?selected]',
    style: {
      'border-color': DERIVED_COLOR,
      'border-width': SELECTED_OUTLINE_WIDTH,
      width: NODE_OUTER_DIAMETER - SELECTED_OUTLINE_WIDTH,
      height: NODE_OUTER_DIAMETER - SELECTED_OUTLINE_WIDTH,
      'underlay-color': DERIVED_COLOR,
      'underlay-opacity': SELECTED_HALO_OPACITY,
      'underlay-padding': SELECTED_HALO_PADDING,
      'underlay-shape': 'ellipse',
    },
  },
  // A selected node a rule enlarges keeps the enlarged size: the selection's own size would draw it small inside its scaled glyph and badges.
  { selector: 'node[?selected][?larger]', style: { width: (NODE_OUTER_DIAMETER - SELECTED_OUTLINE_WIDTH) * STYLE_LARGER_FACTOR, height: (NODE_OUTER_DIAMETER - SELECTED_OUTLINE_WIDTH) * STYLE_LARGER_FACTOR } },
  {
    selector: 'edge[?aggregate]',
    style: {
      width: AGGREGATE_WIDTH,
      'text-background-color': PILL_FILL,
      'text-background-shape': 'roundrectangle',
      'text-background-padding': '4px',
      'text-border-width': PILL_OUTLINE_WIDTH,
      'text-border-style': 'solid',
      'text-border-color': DERIVED_COLOR,
      'text-border-opacity': 1,
    },
  },
  // an aggregate of exactly one relationship is as thin as a stored relationship: a bold line claims more than one
  { selector: 'edge[?aggregate][?single]', style: { width: EDGE_WIDTH } },
  // Below the zoom where captions are read an entity is drawn with its glyph and badge only, and a relationship without its label, except one that is selected, joins a selected entity or has the walk's ring, and an aggregate's count; the one under the pointer is told in the page's own text (the hover tip).
  { selector: 'node.far', style: { 'background-image-opacity': [1, 0, 1] } },
  { selector: 'node.far[note != ""]', style: { 'text-opacity': 0, 'text-background-opacity': 0 } },
  { selector: 'node.far[?selected], node.far[?focused]', style: { 'background-image-opacity': [1, 1, 1] } },
  { selector: 'node.far[?selected][note != ""]', style: { 'text-opacity': 1, 'text-background-opacity': 1 } },
  { selector: 'edge.far', style: { label: 'data(badge)' } },
  { selector: 'edge.far[?selected], edge.far[?focused], edge.far[?touched]', style: { label: 'data(label)' } },
  { selector: 'edge[?selected]', style: { 'line-color': DERIVED_COLOR, 'target-arrow-color': DERIVED_COLOR, width: EDGE_WIDTH + SELECTED_LINE_EXTRA } },
  { selector: 'edge[?selected][?aggregate]', style: { width: AGGREGATE_WIDTH + SELECTED_LINE_EXTRA } },
  { selector: 'edge[?selected][?aggregate][?single]', style: { width: EDGE_WIDTH + SELECTED_LINE_EXTRA } },
  // The ring of the keyboard walk: an outline around an entity and an underlay behind a relationship.
  { selector: 'node[?ringed]', style: { 'outline-width': FOCUS_RING_WIDTH, 'outline-color': DERIVED_COLOR, 'outline-style': 'solid', 'outline-offset': FOCUS_RING_GAP, 'outline-opacity': 1 } },
  // the band has a gap of the canvas colour between it and the line, so a derived or selected relationship keeps its own look inside the ring
  { selector: 'edge[?ringed]', style: { 'underlay-color': DERIVED_COLOR, 'underlay-opacity': 1, 'underlay-padding': FOCUS_RING_WIDTH + FOCUS_RING_GAP, 'line-outline-width': FOCUS_RING_GAP, 'line-outline-color': CAPTION_KNOCKOUT } },
  // The walk's ring on a card is an image of its own, which can keep clear of the pill; the chip of a merged line that holds a selected relationship takes the pill's colours.
  { selector: 'node[?group][?ringed]', style: { 'outline-width': 0 } },
  { selector: 'edge[?held]', style: { color: DERIVED_COLOR, 'text-background-color': ACCENT_SURFACE, 'text-border-color': DERIVED_COLOR } },
];

/** The library's own handle, named here so that a test need not import the library. */
export type RendererCore = Core;

export interface CytoscapeRendererOptions {
  readonly paintCaption?: CaptionPainter;
  readonly paintPill?: PillPainter;
  /** Runs a callback on the next animation frame; tests pass their own. */
  readonly nextFrame?: (callback: () => void) => void;
  /** Gives the library's own handle to a caller as soon as it is made, so a test can send it pointer events a headless drawing has no pointer for. */
  readonly onCore?: (core: RendererCore) => void;
  /** The area the drawing is fitted into; by default the canvas element's, which a headless drawing has none of. */
  readonly canvasSize?: () => Size;
  /** The platform the modifier keys of a click are read for (⌘ toggles on a Mac, Ctrl elsewhere; a Ctrl+click on a Mac is the right-click); by default the browser's. */
  readonly platform?: () => Platform;
}

const browserFrame = (callback: () => void): void => {
  requestAnimationFrame(callback);
};

/** How long a pan to a selected item takes. */
const PAN_MILLISECONDS = 250;

export function createCytoscapeRenderer(options: CytoscapeRendererOptions = {}): CanvasRenderer {
  let core: Core | undefined;
  let fitted = false;
  let fits = 0;
  let paints = false;
  const painter = options.paintCaption ?? paintCaption;
  const pillPainter = options.paintPill ?? paintPill;
  const nextFrame = options.nextFrame ?? browserFrame;
  let tool: PointerTool = 'select';
  let teardown: (() => void) | undefined;
  let surfaced = false;
  /** The canvas size the pan was last set for; a change of size moves the pan by half the difference, so what was at the centre stays there. */
  let sizeShown: Size | undefined;
  /** True while the renderer itself moves the camera (a restore, keeping the centre when the canvas changes size): such a move queues no report, so opening an investigation, in a window of any size, does not write its draft and conflict with another window that has it open; only a pan, a zoom or a fit reports, with the size the canvas is drawn at. */
  let automatic = false;
  let flushViewport: (() => void) | undefined;
  let lastSource: string | null | undefined;
  let lastInvestigation: string | null | undefined;
  // what each item a collapsed group keeps off the drawing is drawn as, kept for the inspection of a development build
  let standIns: ReadonlyMap<string, string> = new Map();
  // The entity being dragged, where it was at the grab, and whether the drag was interrupted: a cancelled drag keeps putting the entity back until the library sees the release.
  let dragging: { readonly id: string; readonly start: Position; readonly tool: PointerTool; readonly pinned: ReadonlySet<string>; cancelled: boolean } | undefined;
  let drawnPinned: ReadonlySet<string> = new Set();
  // The element the pointer is over and the element the canvas draws in, so the cursor follows a change of tool or pin under a pointer that does not move.
  let surface: HTMLElement | undefined;
  let hovered: string | undefined;
  let remembered: string | undefined;
  let far = false;
  let tip: HoverTip | undefined;
  let tipHidden = false;
  let syncTipNow: (() => void) | undefined;
  let tipFocus: string | undefined;
  let farQueue: string[] = [];
  let farScheduled = false;
  const classifyFar = (cy: Core, count: number): void => {
    cy.batch(() => {
      for (let done = 0; farQueue.length > 0 && done < count; done += 1) {
        const id = farQueue.shift();
        const element = id === undefined ? undefined : cy.getElementById(id);
        if (element === undefined || element.empty()) continue;
        if (far) element.addClass('far');
        else element.removeClass('far');
      }
    });
  };
  let snapshotting = false;
  let deferredDraw: { readonly scene: Scene; readonly restore: Viewport | undefined } | undefined;
  const runFarQueue = (): void => {
    farScheduled = false;
    if (snapshotting) return;
    if (core === undefined) {
      farQueue = [];
      return;
    }
    classifyFar(core, FAR_ENTITIES_PER_FRAME);
    if (farQueue.length > 0) scheduleFar();
  };
  const scheduleFar = (): void => {
    if (farScheduled) return;
    farScheduled = true;
    nextFrame(runFarQueue);
  };
  const syncFar = (cy: Core, immediate = false): void => {
    const now = cy.zoom() < CAPTION_MIN_ZOOM;
    if (now !== far) {
      far = now;
      farQueue = far ? [...cy.nodes().map((node) => node.id()), ...cy.edges().filter((edge) => edge.data('label') !== '').map((edge) => edge.id())] : cy.elements('.far').map((element) => element.id());
    }
    if (farQueue.length === 0) return;
    if (immediate) classifyFar(cy, farQueue.length);
    else scheduleFar();
  };
  const showCursor = (): void => {
    if (surface !== undefined) surface.style.cursor = hovered !== undefined && tool !== 'pan' && drawnPinned.has(hovered) ? 'not-allowed' : '';
  };
  let reportFailure: () => void = () => undefined;
  // The ticket of the one viewport report that waits for its frame; a source change drops it, and only the frame that holds the current ticket reports.
  let pendingReport: number | undefined;
  let tickets = 0;
  const captions = new Map<string, string>();
  const captionKey = (line1: string, line2: string): string => `${line1}\u0000${line2}`;
  const captionFor = (line1: string, line2: string): string => {
    const key = captionKey(line1, line2);
    const known = captions.get(key);
    if (known !== undefined) return known;
    const painted = painter(line1, line2);
    captions.set(key, painted);
    return painted;
  };

  const glyphs = new Map<string, string>();
  const glyphFor = (key: IconKey, tone?: StyleTone): string => {
    const name = `${key}\u0000${tone ?? ''}`;
    const known = glyphs.get(name);
    if (known !== undefined) return known;
    const made = glyphUri(key, tone === undefined ? GLYPH_COLOR : STYLE_TONE_COLORS[tone]);
    glyphs.set(name, made);
    return made;
  };
  const styleBadges = new Map<StyleTone, string>();
  const styleBadgeFor = (tone: StyleTone): string => {
    const known = styleBadges.get(tone);
    if (known !== undefined) return known;
    const made = styleBadgeUri(tone);
    styleBadges.set(tone, made);
    return made;
  };
  /** The images of a card: its count badge and glyph, then its pill and the walk's ring when it has them. Drawn again only when one of them changes. */
  const drawCard = (node: ReturnType<Core['getElementById']>, entity: SceneEntity, ringed: boolean): void => {
    const group = entity.group;
    if (group === undefined) return;
    const lines = pillLines(group.selected ?? 0, group.count, group.inside ?? 0);
    const markKey = `${lines.join('\u0000')}\u0000${ringed}`;
    if (node.data('markKey') === markKey) return;
    const pill = paints && lines.length > 0 ? pillPainter(lines) : undefined;
    const ring = ringed ? cardRing(pill) : undefined;
    const marks: readonly CardImage[] = [...(ring === undefined ? [] : [ring]), ...(pill === undefined ? [] : [pill])];
    node.data({ markKey, pill: lines, pillBox: pill, ring: ring !== undefined });
    node.style({
      'background-image': [groupBadgeUri(group.count), glyphFor(entity.look.iconKey), ...marks.map((mark) => mark.uri)],
      'background-width': [`${CARD_BADGE_SIZE}px`, `${GLYPH_SIZE}px`, ...marks.map((mark) => `${mark.width}px`)],
      'background-height': [`${CARD_BADGE_SIZE}px`, `${GLYPH_SIZE}px`, ...marks.map((mark) => `${mark.height}px`)],
      'background-position-x': [`${CARD_BADGE_OFFSET}px`, `${CARD_GLYPH_INSET}px`, ...marks.map((mark) => `${mark.x}px`)],
      'background-position-y': [`${CARD_BADGE_OFFSET}px`, '50%', ...marks.map((mark) => `${mark.y}px`)],
      'background-fit': ['none', 'none', ...marks.map(() => 'none' as const)],
      'background-repeat': ['no-repeat', 'no-repeat', ...marks.map(() => 'no-repeat' as const)],
      'background-image-containment': ['over', 'inside', ...marks.map(() => 'over' as const)],
      'background-clip': ['none', 'node', ...marks.map(() => 'none' as const)],
    });
  };
  const badge = pinBadgeUri();
  // The images in their slots: a slot that has no image yet but is followed by one holds a clear pixel, so every image keeps its own place.
  const imagesFor = (iconKey: IconKey, pinned: boolean, caption?: string, style?: StyleLook): string[] => {
    const marked = style?.badge !== undefined;
    return [glyphFor(iconKey, style?.color), ...(caption === undefined ? (pinned || marked ? [NO_CAPTION] : []) : [caption]), ...(pinned ? [badge] : marked ? [NO_CAPTION] : []), ...(style?.badge === undefined ? [] : [styleBadgeFor(style.badge)])];
  };
  // A caption is painted and encoded on a canvas of its own, which costs a millisecond or more, so an entity is drawn at once with its glyph and the captions follow in the next frames, a few at a time; the frame that adds many entities then stays short.
  let captionQueue: CaptionJob[] = [];
  let captionsScheduled = false;
  const paintQueuedCaptions = (budget = CAPTION_BUDGET_MS): void => {
    captionsScheduled = false;
    const cy = core;
    if (cy === undefined) {
      captionQueue = [];
      return;
    }
    const started = performance.now();
    try {
      while (captionQueue.length > 0 && performance.now() - started < budget) {
        const job = captionQueue.shift();
        const node = job === undefined ? undefined : cy.getElementById(job.id);
        if (job === undefined || node === undefined || node.empty() || node.data('lookKey') !== job.key) continue;
        node.style('background-image', imagesFor(job.iconKey, job.pinned, captionFor(job.line1, job.line2), job.style));
      }
    } catch {
      captionQueue = [];
      reportFailure();
      return;
    }
    if (captionQueue.length > 0) scheduleCaptions();
  };
  const scheduleCaptions = (): void => {
    if (captionsScheduled) return;
    captionsScheduled = true;
    nextFrame(() => paintQueuedCaptions());
  };

  // Where the positions come from while the live layout runs: the entities in it are not moved to the scene's positions by a drawing.
  let live: Map<string, Position> | undefined;
  let onDragging: ((id: string, position: Position | undefined) => void) | undefined;
  let onDragCancelled: ((id: string, start: Position) => void) | undefined;

  const cancelDrag = (): void => {
    if (core === undefined || dragging === undefined || dragging.cancelled) return;
    dragging.cancelled = true;
    onDragCancelled?.(dragging.id, { ...dragging.start });
    core.getElementById(dragging.id).position({ ...dragging.start });
  };

  const requireCore = (): Core => {
    if (core === undefined) throw new Error('the renderer is not mounted');
    return core;
  };

  // A fit shows every entity even when that needs a zoom below the minimum; the minimum then follows the fit, so the wheel cannot zoom out further and zooming in moves toward the range.
  // A drawing with no canvas element has no size of its own (the library reports 1 x 1), so it has none unless a caller says one.
  // The walk moves the view to an element it reaches that is outside the canvas, so its ring and its tip can be seen.
  const revealFocused = (cy: Core, id: string): void => {
    const size = sizeOf(cy);
    if (size.width === 0 || size.height === 0) return;
    const entity = cy.nodes().toArray().find((node) => node.id() === id);
    const relationship = cy.edges().toArray().find((edge) => edge.id() === id);
    const at = entity !== undefined ? entity.renderedPosition() : relationship?.renderedMidpoint();
    if (at === undefined) return;
    const inside = (value: number, extent: number): number => Math.min(Math.max(value, FIT_PADDING), extent - FIT_PADDING) - value;
    const dx = inside(at.x, size.width);
    const dy = inside(at.y, size.height);
    if (dx !== 0 || dy !== 0) cy.panBy({ x: dx, y: dy });
  };
  const sizeOf = (cy: Core): Size => options.canvasSize?.() ?? (surfaced ? { width: cy.width(), height: cy.height() } : { width: 0, height: 0 });

  const canvasOf = (cy: Core): Pick<Viewport, 'canvas'> => {
    const size = sizeOf(cy);
    return size.width > 0 && size.height > 0 ? { canvas: size } : {};
  };

  const automatically = (move: () => void): void => {
    automatic = true;
    try {
      move();
    } finally {
      automatic = false;
    }
  };

  const showViewport = (cy: Core, viewport: Viewport, restored = false): void => {
    const size = sizeOf(cy);
    const shift = viewport.canvas !== undefined && size.width > 0 && size.height > 0 ? { x: (size.width - viewport.canvas.width) / 2, y: (size.height - viewport.canvas.height) / 2 } : { x: 0, y: 0 };
    cy.minZoom(Math.min(ZOOM_MIN, viewport.zoom));
    const show = (): void => {
      cy.viewport({ zoom: viewport.zoom, pan: { x: viewport.x + shift.x, y: viewport.y + shift.y } });
    };
    if (restored) automatically(show);
    else show();
    sizeShown = size.width > 0 && size.height > 0 ? size : viewport.canvas;
  };

  /** True when the camera moved to keep the centre. */
  const keepCentre = (cy: Core): boolean => {
    const size = sizeOf(cy);
    if (size.width <= 0 || size.height <= 0) return false;
    if (sizeShown === undefined) {
      sizeShown = size;
      return false;
    }
    if (size.width === sizeShown.width && size.height === sizeShown.height) return false;
    const before = sizeShown;
    sizeShown = size;
    automatically(() => {
      cy.panBy({ x: (size.width - before.width) / 2, y: (size.height - before.height) / 2 });
    });
    return true;
  };

  const fitEntities = (cy: Core, entitiesOnly = false): void => {
    const entities = cy.nodes('[!remainder]');
    const counted = entitiesOnly && !entities.empty() ? entities : cy.nodes();
    const viewport = fitViewport(counted.boundingBox({}), sizeOf(cy), FIT_PADDING);
    if (viewport !== undefined) showViewport(cy, viewport);
  };

  const settle = async (): Promise<void> => {
    for (let frame = 0; frame < SNAPSHOT_SETTLE_FRAMES; frame += 1) await new Promise<void>((resolve) => nextFrame(resolve));
  };

  // The picture shows every caption and label whatever the zoom, and no mark of the person's own work (selection, focus ring); both are put back as they were.
  const takePicture = async (cy: Core, bounds: SnapshotBounds): Promise<Blob> => {
    if (snapshotting) throw new Error('a picture is already being made');
    snapshotting = true;
    const farElements = cy.elements('.far');
    const marked = MARKS.map((mark) => ({ mark, elements: cy.elements().filter((element) => element.data(mark) === true) }));
    try {
      cy.batch(() => {
        farElements.removeClass('far');
        for (const { mark, elements } of marked) elements.data(mark, false);
      });
      paintQueuedCaptions(Infinity);
      await settle();
      // the library sizes the picture from the box of all elements, rounded up, and multiplies by the screen's pixel ratio unless a largest size is given, so the sizes it must not pass are given
      const box = cy.elements().boundingBox();
      const width = Math.ceil(box.w);
      const height = Math.ceil(box.h);
      const scale = snapshotScale({ width, height }, bounds);
      return await cy.png({ output: 'blob-promise', full: true, bg: CAPTION_KNOCKOUT, maxWidth: Math.max(1, Math.floor(width * scale)), maxHeight: Math.max(1, Math.floor(height * scale)) });
    } finally {
      cy.batch(() => {
        for (const { mark, elements } of marked) elements.data(mark, true);
        if (far) farElements.addClass('far');
      });
      snapshotting = false;
      if (farQueue.length > 0) scheduleFar();
      const later = deferredDraw;
      deferredDraw = undefined;
      if (later !== undefined) renderer.draw(later.scene, later.restore);
    }
  };

  const renderer: CanvasRenderer = {
    snapshot(bounds) {
      const cy = core;
      if (cy === undefined) return Promise.reject(new SnapshotUnavailable('not-mounted'));
      if (cy.nodes().empty()) return Promise.reject(new SnapshotUnavailable('empty'));
      return takePicture(cy, bounds);
    },
    mount(container, events, viewport) {
      if (core !== undefined) throw new Error('the renderer is already mounted');
      onDragging = events.dragging;
      onDragCancelled = events.dragCancelled;
      const created = cytoscape({ container, headless: container === undefined, styleEnabled: true, style: STYLE, layout: { name: 'preset' }, minZoom: ZOOM_MIN, maxZoom: ZOOM_MAX, ...POINTER });
      const report = (): void => {
        if (core === created) events.viewport({ zoom: created.zoom(), x: created.pan().x, y: created.pan().y, ...canvasOf(created) });
      };
      created.on('viewport', () => {
        created.minZoom(Math.min(ZOOM_MIN, created.zoom()));
        if (automatic || pendingReport !== undefined) return;
        tickets += 1;
        const ticket = tickets;
        pendingReport = ticket;
        nextFrame(() => {
          if (pendingReport !== ticket) return;
          pendingReport = undefined;
          report();
        });
      });
      flushViewport = () => {
        if (pendingReport === undefined) return;
        pendingReport = undefined;
        report();
      };
      surface = container;
      tip = container === undefined ? undefined : createHoverTip(container);
      // Where the readable caption of the element under the pointer hangs, shown only below the zoom where the drawn captions are left out; it goes with a pan, a zoom or a grab, and comes back with the next element the pointer enters.
      const syncTip = (): void => {
        const hover = created.elements('.hovered').first();
        const element = hover.nonempty() ? hover : created.elements('[?focused]').first();
        if (tip === undefined || tipHidden || !far || element.empty()) {
          tip?.hide();
          return;
        }
        if (element.isNode()) {
          const title = String(element.data('title') ?? '');
          const at = element.renderedPosition();
          if (title === '') tip.hide();
          else tip.show({ title, detail: String(element.data('detail') ?? '') }, { x: at.x, y: at.y + element.renderedHeight() / 2 + TIP_GAP });
          return;
        }
        const label = String(element.data('tip') || element.data('label') || '');
        const at = element.renderedMidpoint();
        if (label === '') tip.hide();
        else tip.show({ title: label, detail: undefined }, { x: at.x, y: at.y + TIP_GAP });
      };
      const enter = (element: EdgeSingular | NodeSingular): void => {
        remembered = element.id();
        element.addClass('hovered');
        hovered = element.isNode() ? element.id() : undefined;
        tipHidden = false;
        syncTip();
        showCursor();
      };
      const dropTip = (): void => {
        tipHidden = true;
        tip?.hide();
      };
      created.on('pan zoom grab', dropTip);
      created.on('mouseover', 'node, edge', (event) => enter(event.target));
      created.on('mouseout', 'node, edge', (event) => {
        event.target.removeClass('hovered');
        remembered = undefined;
        hovered = undefined;
        syncTip();
        showCursor();
      });
      // The library tells an element it was left only when another one is entered, so the pointer leaving the canvas clears what shows, and the pointer coming back takes it up again.
      created.on('mouseout', (event) => {
        if (event.target !== created) return;
        created.elements('.hovered').removeClass('hovered');
        hovered = undefined;
        syncTip();
        showCursor();
      });
      created.on('mouseover', (event) => {
        if (event.target !== created || remembered === undefined) return;
        const element = created.getElementById(remembered);
        if (element.nonempty()) enter(element);
        else remembered = undefined;
      });
      created.on('zoom', () => syncFar(created));
      syncTipNow = syncTip;
      // A menu is asked for by a right-click and, on a Mac, by a click with Ctrl held; never while a box is being drawn.
      const requestMenu = (target: Core | EdgeSingular | NodeSingular, pointer: MouseEvent): void => {
        if (gesture.active) return;
        const at = { x: pointer.clientX, y: pointer.clientY };
        if (target === created) events.contextMenu({ target: undefined, ...at });
        else if ('isNode' in target) events.contextMenu({ target: { kind: target.isNode() ? 'node' : 'relationship', key: target.id() }, ...at });
      };
      let ignoreTap = false;
      created.on('tap', (event) => {
        if (ignoreTap) {
          ignoreTap = false;
          return;
        }
        const { target } = event;
        const original = event.originalEvent instanceof MouseEvent ? event.originalEvent : undefined;
        const shift = original?.shiftKey === true;
        const modifier = original === undefined ? 'none' : modifierOf(original, (options.platform ?? detectPlatform)());
        if (modifier === 'menu') {
          // on a Mac the system's right-click arrives as a left press with Ctrl held, which the library reports as a tap
          if (original !== undefined) requestMenu(target, original);
          return;
        }
        const toggle = modifier === 'toggle' ? { toggle: true } : {};
        if (target === created) events.click({ target: undefined, shift, ...toggle });
        else if ('isNode' in target) events.click({ target: target.id(), shift, ...toggle });
      });
      const overlay = container === undefined ? undefined : createBoxOverlay(container);
      const noOverlay: BoxOverlay = { show: () => undefined, hide: () => undefined };
      const gesture = createBoxGesture({
        overlay: overlay ?? noOverlay,
        centres: () => new Map(created.nodes().map((node) => [node.id(), node.renderedPosition()])),
        select: events.box,
      });
      const insideCanvas = (at: Position): boolean => {
        const size = sizeOf(created);
        return !(size.width > 0 && size.height > 0) || (at.x >= 0 && at.y >= 0 && at.x <= size.width && at.y <= size.height);
      };
      // The library turns a Shift-drag into its own box selection, which is off here, so in the mode pan a Shift-drag moves the view by hand.
      let shiftPan: { readonly origin: Position; readonly pan: Position } | undefined;
      // The event's own position is worked out from the view, which this pan moves, so the pointer's position is read from the browser event.
      const pointer = (event: { readonly originalEvent: unknown; readonly renderedPosition: Position }): Position => {
        if (container === undefined || !(event.originalEvent instanceof MouseEvent)) return event.renderedPosition;
        const rect = container.getBoundingClientRect();
        return { x: event.originalEvent.clientX - rect.left, y: event.originalEvent.clientY - rect.top };
      };
      created.on('tapstart', (event) => {
        ignoreTap = false;
        if (event.target !== created) return;
        const shift = event.originalEvent instanceof MouseEvent && event.originalEvent.shiftKey;
        if (tool === 'pan' && shift) {
          shiftPan = { origin: pointer(event), pan: { ...created.pan() } };
          created.userPanningEnabled(false);
          return;
        }
        if (tool === 'pan' || (tool === 'select' && !shift)) return;
        created.userPanningEnabled(false);
        gesture.start(event.renderedPosition, shift);
      });
      created.on('tapdrag', (event) => {
        if (shiftPan !== undefined) {
          const at = pointer(event);
          created.pan({ x: shiftPan.pan.x + at.x - shiftPan.origin.x, y: shiftPan.pan.y + at.y - shiftPan.origin.y });
        } else {
          gesture.move(event.renderedPosition);
        }
      });
      const cancelBox = (): void => {
        if (shiftPan !== undefined) {
          shiftPan = undefined;
          created.userPanningEnabled(true);
        }
        if (!gesture.active) return;
        gesture.cancel();
        ignoreTap = true;
        created.userPanningEnabled(true);
      };
      created.on('tapend', (event) => {
        if (shiftPan !== undefined) {
          shiftPan = undefined;
          created.userPanningEnabled(true);
        }
        if (!gesture.active) return;
        if (!insideCanvas(event.renderedPosition)) {
          cancelBox();
          return;
        }
        gesture.end(event.renderedPosition);
        created.userPanningEnabled(true);
      });
      created.on('grab', (event) => {
        const node = event.target;
        dragging = { id: node.id(), start: { x: node.position('x'), y: node.position('y') }, tool, pinned: drawnPinned, cancelled: false };
        onDragging?.(node.id(), { ...dragging.start });
      });
      created.on('drag', () => {
        if (dragging?.cancelled === true) created.getElementById(dragging.id).position({ ...dragging.start });
        else if (dragging !== undefined) onDragging?.(dragging.id, { x: created.getElementById(dragging.id).position('x'), y: created.getElementById(dragging.id).position('y') });
      });
      created.on('dragfree', (event) => {
        const drag = dragging;
        dragging = undefined;
        if (drag === undefined || drag.cancelled || event.target.id() !== drag.id) return;
        if (!insideCanvas(event.renderedPosition)) {
          event.target.position({ ...drag.start });
          onDragCancelled?.(drag.id, { ...drag.start });
          return;
        }
        onDragging?.(drag.id, undefined);
        const position = { x: event.target.position('x'), y: event.target.position('y') };
        if (position.x !== drag.start.x || position.y !== drag.start.y) events.move({ id: drag.id, position });
      });
      created.on('free', () => {
        if (dragging?.cancelled === true) dragging = undefined;
      });
      created.on('cxttap', (event) => {
        const { target, originalEvent } = event;
        if (originalEvent instanceof MouseEvent) requestMenu(target, originalEvent);
      });
      const restoreNativeMenu = container === undefined ? undefined : suppressNativeMenu(container);
      container?.addEventListener('pointercancel', cancelBox);
      container?.addEventListener('pointercancel', cancelDrag);
      const stopFollowing = container === undefined ? undefined : followSize(container, () => {
        if (core === created) {
          created.resize();
          const moved = keepCentre(created);
          dropTip();
          if (moved) events.resized?.();
        }
      });
      window.addEventListener('blur', cancelBox);
      window.addEventListener('blur', cancelDrag);
      teardown = () => {
        onDragging = undefined;
        onDragCancelled = undefined;
        live = undefined;
        restoreNativeMenu?.();
        stopFollowing?.();
        container?.removeEventListener('pointercancel', cancelBox);
        container?.removeEventListener('pointercancel', cancelDrag);
        window.removeEventListener('blur', cancelBox);
        window.removeEventListener('blur', cancelDrag);
        dragging = undefined;
        gesture.cancel();
        overlay?.dispose();
        tip?.dispose();
        tip = undefined;
        syncTipNow = undefined;
        hovered = undefined;
        remembered = undefined;
        showCursor();
        surface = undefined;
      };
      reportFailure = events.failed;
      options.onCore?.(created);
      core = created;
      surfaced = container !== undefined;
      if (viewport !== undefined) showViewport(created, viewport, true);
      fitted = viewport !== undefined;
      fits = 0;
      paints = container !== undefined || options.paintCaption !== undefined || options.paintPill !== undefined;
    },
    draw(scene: Scene, restore?: Viewport) {
      if (snapshotting) {
        deferredDraw = { scene, restore };
        return;
      }
      const cy = requireCore();
      tool = scene.tool;
      if (__DEV_TOOLS__) standIns = scene.standIns ?? new Map();
      const firstDraw = lastSource === undefined;
      const anotherInvestigation = scene.investigation !== lastInvestigation;
      lastInvestigation = scene.investigation;
      let anotherSource = false;
      if (scene.source !== lastSource) {
        cancelDrag();
        if (lastSource !== undefined) {
          fitted = false;
          pendingReport = undefined;
          anotherSource = true;
        }
        lastSource = scene.source;
      }
      const wantedEntities = new Set(scene.entities.map((entity) => entity.id));
      const wantedRelationships = new Set(scene.relationships.map((relationship) => relationship.id));
      if (dragging !== undefined && (scene.tool !== dragging.tool || !sameKeys(scene.pinned, dragging.pinned) || !wantedEntities.has(dragging.id))) cancelDrag();
      drawnPinned = scene.pinned;
      let retained = 0;
      const hadEntities = cy.nodes().nonempty();
      cy.batch(() => {
        cy.edges().filter((edge) => !wantedRelationships.has(edge.id())).remove();
        cy.nodes().filter((node) => !wantedEntities.has(node.id())).remove();
        for (const entity of scene.entities) {
          const existing = cy.getElementById(entity.id);
          if (!existing.empty()) retained += 1;
          if (existing.empty()) cy.add({ group: 'nodes', data: { id: entity.id }, position: { ...entity.position }, ...(far ? { classes: 'far' } : {}) });
          else if ((dragging === undefined || dragging.cancelled || dragging.id !== entity.id) && !live?.has(entity.id) && (existing.position('x') !== entity.position.x || existing.position('y') !== entity.position.y)) existing.position({ ...entity.position });
          const node = cy.getElementById(entity.id);
          const card = entity.group !== undefined;
          const remainder = entity.remainder === true || card;
          if (node.data('remainder') !== remainder) node.data('remainder', remainder);
          if (node.data('group') !== card) node.data('group', card);
          const grabbable = (!remainder || card) && scene.tool !== 'pan' && !scene.pinned.has(entity.id);
          if (node.grabbable() !== grabbable) {
            if (grabbable) node.grabify();
            else node.ungrabify();
          }
          const pinned = scene.pinned.has(entity.id);
          const style = entity.look.style;
          const lookKey = `${entity.look.iconKey}\u0000${entity.look.line1}\u0000${entity.look.line2}\u0000${pinned}\u0000${style?.badge ?? ''}\u0000${style?.color ?? ''}\u0000${style?.larger === true}\u0000${entity.look.tip?.detail ?? ''}`;
          if (card && node.data('lookKey') !== lookKey) {
            node.data({ lookKey, caption: `${entity.look.line1}\n${entity.look.line2}`, title: entity.look.line1, detail: entity.look.tip?.detail ?? entity.look.line2, markKey: '' });
          } else if (!card && node.data('lookKey') !== lookKey) {
            node.data({ lookKey, caption: `${entity.look.line1}\n${entity.look.line2}`, title: entity.look.tip?.title ?? entity.look.line1, detail: entity.look.tip?.detail ?? entity.look.line2, styleColor: style?.color ?? '', larger: style?.larger === true, lowerPin: pinned && style?.badge !== undefined });
            if (paints) {
              const known = captions.get(captionKey(entity.look.line1, entity.look.line2));
              node.style('background-image', imagesFor(entity.look.iconKey, pinned, known, style));
              if (known === undefined) captionQueue.push({ id: entity.id, key: lookKey, iconKey: entity.look.iconKey, line1: entity.look.line1, line2: entity.look.line2, pinned, ...(style === undefined ? {} : { style }) });
            }
          }
        }
        for (const relationship of scene.relationships) {
          const existing = cy.getElementById(relationship.id);
          if (existing.empty()) cy.add({ group: 'edges', data: { id: relationship.id, source: relationship.from, target: relationship.to, remainder: relationship.remainder === true, ...edgeData(relationship.look) }, ...(far && relationship.look.label !== undefined ? { classes: 'far' } : {}) });
          else {
            existing.data(edgeData(relationship.look));
            if (existing.data('remainder') !== (relationship.remainder === true)) existing.data('remainder', relationship.remainder === true);
            if (far && relationship.look.label !== undefined) existing.addClass('far');
            if (existing.source().id() !== relationship.from || existing.target().id() !== relationship.to) existing.move({ source: relationship.from, target: relationship.to });
          }
        }
      });
      if (captionQueue.length > 0) scheduleCaptions();
      cy.batch(() => {
        for (const item of [...scene.entities, ...scene.relationships]) {
          const element = cy.getElementById(item.id);
          const selected = scene.selection.has(item.id) || (!('position' in item) && item.look.holdsSelected === true);
          if (element.data('selected') !== selected) element.data('selected', selected);
          const focused = scene.focused === item.id;
          if (element.data('focused') !== focused) element.data('focused', focused);
          const ringed = focused && scene.focusRing !== false;
          if (element.data('ringed') !== ringed) element.data('ringed', ringed);
          if ('position' in item && item.group !== undefined) drawCard(element, item, ringed);
          if (element.isNode()) {
            const note = scene.noted !== undefined && scene.noted.key === item.id ? scene.noted.text : '';
            if (element.data('note') !== note) element.data('note', note);
          }
        }
      });
      if (hovered !== undefined && !wantedEntities.has(hovered)) hovered = undefined;
      if (scene.focused !== tipFocus) {
        tipFocus = scene.focused;
        if (scene.focused !== undefined) revealFocused(cy, scene.focused);
        tipHidden = false;
      }
      syncTipNow?.();
      if (remembered !== undefined && cy.getElementById(remembered).empty()) remembered = undefined;
      showCursor();
      syncFar(cy, true);
      const replaced = hadEntities && scene.entities.length > 0 && retained === 0;
      if (scene.view === 'fit' && scene.entities.length > 0 && (!fitted || replaced)) {
        if (restore !== undefined && (firstDraw || anotherSource || anotherInvestigation || replaced)) showViewport(cy, restore, true);
        else {
          fitEntities(cy);
          fits += 1;
        }
        syncFar(cy, true);
      }
      if (scene.entities.length > 0) fitted = true;
    },
    show(viewport) {
      showViewport(requireCore(), viewport, true);
    },
    fit(entitiesOnly) {
      const cy = requireCore();
      if (cy.nodes().empty()) return;
      fitEntities(cy, entitiesOnly === true);
    },
    fitAround(keys, clearOfX) {
      const cy = requireCore();
      const wanted = new Set(keys);
      const items = cy.elements().filter((item) => wanted.has(item.id()));
      if (items.empty()) return;
      const size = sizeOf(cy);
      const left = surface === undefined ? 0 : Math.min(Math.max(0, clearOfX - surface.getBoundingClientRect().left), size.width / 2);
      const viewport = fitViewport(items.boundingBox({}), { width: size.width - left, height: size.height }, FIT_PADDING);
      if (viewport !== undefined) showViewport(cy, { ...viewport, x: viewport.x + left });
    },
    anchorOf(key) {
      const cy = requireCore();
      if (surface === undefined) return undefined;
      const rect = surface.getBoundingClientRect();
      if (key === undefined) return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      const entity = cy.nodes().toArray().find((node) => node.id() === key);
      const relationship = cy.edges().toArray().find((edge) => edge.id() === key);
      const at = entity !== undefined ? entity.renderedPosition() : relationship?.renderedMidpoint();
      return at === undefined ? undefined : { x: rect.left + at.x, y: rect.top + at.y };
    },
    boxOf(key) {
      const cy = requireCore();
      if (surface === undefined && options.canvasSize === undefined) return undefined;
      const rect = surface?.getBoundingClientRect() ?? { left: 0, top: 0 };
      const node = cy.nodes().toArray().find((candidate) => candidate.id() === key);
      if (node === undefined) {
        const at = cy.edges().toArray().find((edge) => edge.id() === key)?.renderedMidpoint();
        return at === undefined ? undefined : { left: rect.left + at.x, top: rect.top + at.y, right: rect.left + at.x, bottom: rect.top + at.y };
      }
      const at = node.renderedPosition();
      const left = rect.left + at.x - node.renderedWidth() / 2;
      const top = rect.top + at.y - node.renderedHeight() / 2;
      const symbol = { left, top, right: left + node.renderedWidth(), bottom: top + node.renderedHeight() };
      // a card's pill hangs below it and can be wider; it is placed from the card's corner, in the drawing's own units
      const pill: unknown = node.data('pillBox');
      if (!isCardImage(pill)) return symbol;
      const zoom = cy.zoom();
      return { left: Math.min(symbol.left, left + pill.x * zoom), top, right: Math.max(symbol.right, left + (pill.x + pill.width) * zoom), bottom: Math.max(symbol.bottom, top + (pill.y + pill.height) * zoom) };
    },
    centerOn(key) {
      const cy = requireCore();
      const element = cy.getElementById(key);
      if (!element.empty()) cy.center(element);
    },
    panBy(delta, animate) {
      const cy = requireCore();
      cy.stop();
      const pan = { x: cy.pan().x + delta.x, y: cy.pan().y + delta.y };
      if (animate) cy.animate({ pan }, { duration: PAN_MILLISECONDS, easing: 'ease-in-out' });
      else cy.pan(pan);
    },
    stopPan() {
      requireCore().stop();
    },
    zoomBy(factor) {
      const cy = requireCore();
      cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
    },
    inspect(): Inspection {
      const cy = requireCore();
      const inspection: Inspection = {
        fits,
        viewport: { zoom: cy.zoom(), x: cy.pan().x, y: cy.pan().y },
        zoomLimits: { min: cy.minZoom(), max: cy.maxZoom() },
        boundingBox: cy.nodes().empty() ? undefined : cy.nodes().renderedBoundingBox({}),
        interaction: { panning: cy.userPanningEnabled(), zooming: cy.userZoomingEnabled(), boxSelecting: cy.boxSelectionEnabled(), nodesGrabbable: cy.nodes().map((node) => node.grabbable()).includes(true), nodesSelectable: !cy.autounselectify() },
        cards: cy.nodes('[?group]').map((node) => {
          const lines: unknown = node.data('pill');
          return { id: node.id(), pill: Array.isArray(lines) ? lines.map(String) : [], ringed: node.data('ringed') === true, ring: node.data('ring') === true };
        }),
        remainders: cy.nodes('[?remainder][!group]').map((node) => ({ id: node.id(), caption: String(node.data('caption') ?? ''), grabbable: node.grabbable() })),
        nodes: cy.nodes('[!remainder]').map((node) => {
          const image = node.style('background-image');
          const layers = image === 'none' ? [] : image.split(' ');
          const opacities = String(node.style('background-image-opacity')).split(' ').map(Number);
          const shownAt = (layer: number): boolean => (opacities[layer] ?? 1) > 0;
          return { id: node.id(), diameter: parseFloat(node.style('width')), outline: node.style('border-color'), outlineWidth: parseFloat(node.style('border-width')), halo: parseFloat(node.style('underlay-opacity')) > 0, images: layers, caption: String(node.data('caption') ?? ''), captionShown: shownAt(1), glyphShown: shownAt(0), badgeShown: layers.length === 3 && shownAt(2), focused: parseFloat(node.style('outline-width')) > 0, selected: node.data('selected') === true };
        }),
        edges: cy.edges('[!remainder]').map((edge) => ({
          id: edge.id(),
          source: edge.source().id(),
          target: edge.target().id(),
          width: parseFloat(edge.style('width')),
          color: edge.style('line-color'),
          lineStyle: edge.style('line-style'),
          arrow: edge.style('target-arrow-shape'),
          label: edge.style('label'),
          labelOutline: parseFloat(edge.style('text-border-width')),
          labelShown: edge.style('label') !== '',
          lineShown: edge.style('display') !== 'none' && edge.style('visibility') === 'visible' && parseFloat(edge.style('opacity')) > 0 && parseFloat(edge.style('line-opacity')) > 0 && parseFloat(edge.style('width')) > 0,
          focused: parseFloat(edge.style('underlay-opacity')) > 0,
          lineOutline: parseFloat(edge.style('line-outline-width')),
          selected: edge.data('selected') === true,
        })),
      };
      return __DEV_TOOLS__ ? withStandIns(inspection, standIns) : inspection;
    },
    describe(): DrawnCounts {
      const cy = requireCore();
      return { entities: cy.nodes('[!remainder]').length, relationships: cy.edges('[!remainder]').length };
    },
    viewport() {
      const cy = requireCore();
      return { zoom: cy.zoom(), x: cy.pan().x, y: cy.pan().y, ...canvasOf(cy) };
    },
    placeLive(positions) {
      const cy = requireCore();
      live ??= new Map();
      cy.batch(() => {
        for (const [id, position] of positions) {
          const node = cy.getElementById(id);
          if (node.empty() || (dragging?.id === id && !dragging.cancelled)) continue;
          node.position({ ...position });
          live?.set(id, position);
        }
      });
    },
    endLive() {
      live = undefined;
    },
    positions() {
      return new Map(requireCore().nodes('[!remainder]').map((node) => [node.id(), { x: node.position('x'), y: node.position('y') }]));
    },
    dispose() {
      captionQueue = [];
      farQueue = [];
      reportFailure = () => undefined;
      flushViewport?.();
      flushViewport = undefined;
      teardown?.();
      teardown = undefined;
      core?.destroy();
      core = undefined;
    },
  };
  return renderer;
}
