import type { SnapshotBounds } from './snapshot.js';
import type { Box } from './show-item.js';
import type { SourceProfile } from '@neburyx/contracts';
import type { PointerTool, Position, Viewport } from '../state/presentation-state.js';
import type { EntityLook } from './entity-look.js';
import type { RelationshipLook } from './relationship-look.js';
import type { BoxSelection } from './box-selection.js';
import type { Click } from './selection-gestures.js';

export interface SceneEntity {
  readonly id: string;
  readonly position: Position;
  readonly look: EntityLook;
  /** Stands for neighbors that are not loaded (an aggregate node): drawn, never selected, pinned, dragged, counted or saved. */
  readonly remainder?: boolean;
  /** The card of a collapsed group: never selected, pinned, counted or saved, but dragged, which moves its members; `count` is its loaded members. */
  /** `selected` counts its selected members and `inside` the selected relationships between members, which the card says for them; absent when none. */
  readonly group?: { readonly id: string; readonly count: number; readonly selected?: number; readonly inside?: number };
}

export interface SceneRelationship {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly look: RelationshipLook;
  /** Joins an aggregate node to the node it belongs to. */
  readonly remainder?: boolean;
}

export interface Scene {
  /** Each loaded item a collapsed group keeps off the drawing, with the key of what is drawn in its place: the card, or a merged line. */
  readonly standIns?: ReadonlyMap<string, string>;
  /** What the walk says where it stands, when a group changes what that is. */
  readonly walkSaid?: string;
  readonly entities: readonly SceneEntity[];
  readonly relationships: readonly SceneRelationship[];
  readonly profile: SourceProfile | undefined;
  /** The source the entities belong to; a different one starts a new drawing that is fitted again. */
  readonly source: string | null;
  /** The investigation the entities belong to, by its ID; another one is shown with its stored view where it has one. */
  readonly investigation?: string | null;
  /** What a drag on empty canvas does. */
  readonly tool: PointerTool;
  /** The keys of the drawn entities and relationships that are selected. */
  readonly selection: ReadonlySet<string>;
  /** The keys of the drawn entities that are pinned: they cannot be dragged. */
  readonly pinned: ReadonlySet<string>;
  /** The text drawn under the entity another window selected, while that selection stands: the key of the drawn entity and the words. Never drawn for a relationship or for a key that is not drawn. */
  readonly noted?: { readonly key: string; readonly text: string } | undefined;
  /** The key of the drawn element the walk is at, which the drawing rings; undefined when the walk is off. */
  readonly focused?: string | undefined;
  /** False while a menu holds the focus: the walk's element is still told and revealed, and its ring is not drawn, so that one ring shows at a time. */
  readonly focusRing?: boolean;
  /** Relationships that are loaded but not drawn, because an entity they join is not loaded. */
  readonly omitted: number;
  /** Whether the viewport is set to show everything when a graph is first drawn, or left as the entities' own positions give it. */
  readonly view: 'fit' | 'as-drawn';
}

export interface DrawnCounts {
  readonly entities: number;
  readonly relationships: number;
}

/** What the renderer has drawn, read back from its own styles. */
export interface Inspection {
  readonly fits: number;
  readonly viewport: Viewport;
  /** The zoom limits as they stand now: the minimum follows a fit that had to go below it. */
  readonly zoomLimits: { readonly min: number; readonly max: number };
  /** The box the entities cover on screen, caption space included as the fit counts it, or undefined when none is drawn. */
  readonly boundingBox: { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number } | undefined;
  readonly interaction: { readonly panning: boolean; readonly zooming: boolean; readonly boxSelecting: boolean; readonly nodesGrabbable: boolean; readonly nodesSelectable: boolean };
  /** The aggregate nodes drawn and their captions; they are not among `nodes`. */
  readonly remainders: readonly { readonly id: string; readonly caption: string; readonly grabbable: boolean }[];
  readonly nodes: readonly { readonly id: string; readonly diameter: number; readonly outline: string; readonly outlineWidth: number; readonly halo: boolean; readonly images: readonly string[]; readonly caption: string; readonly captionShown: boolean; readonly glyphShown: boolean; readonly badgeShown: boolean; readonly focused: boolean; readonly selected: boolean }[];
  /** `standsFor`, in a development build only: the relationships a merged line is drawn for, none for a line drawn for itself. */
  readonly edges: readonly { readonly id: string; readonly source: string; readonly target: string; readonly width: number; readonly color: string; readonly lineStyle: string; readonly arrow: string; readonly label: string; readonly labelOutline: number; readonly labelShown: boolean; readonly lineShown: boolean; readonly focused: boolean; readonly lineOutline: number; readonly selected: boolean; readonly standsFor?: readonly string[] }[];
  /** The cards of collapsed groups with the lines of their pill and whether the walk's ring is on them; in a development build only, `members` are the members it is drawn for (those otherwise drawn, not those hidden or filtered out), and `inside` the relationships between them, which have no line. */
  readonly cards: readonly { readonly id: string; readonly pill: readonly string[]; readonly ringed: boolean; readonly ring: boolean; readonly members?: readonly string[]; readonly inside?: readonly string[] }[];
}

/** A right-click: the drawn item it landed on, or none for empty canvas, and where the pointer was in the browser window. */
export interface RightClick {
  readonly target: { readonly kind: 'node' | 'relationship'; readonly key: string } | undefined;
  readonly x: number;
  readonly y: number;
}

export interface EntityMove {
  readonly id: string;
  readonly position: Position;
}

/** What the renderer tells the canvas about the viewer's own actions. */
export interface CanvasEvents {
  /** A click on a drawn item (its key) or on empty canvas, with or without Shift; not a drag. */
  readonly click: (click: Click) => void;
  /** A box was drawn: the entities whose centre it holds, and whether Shift was held when it started. */
  readonly box: (box: BoxSelection) => void;
  /** The pan and zoom after a change, at most once per animation frame; the last report is the final view. */
  readonly viewport: (viewport: Viewport) => void;
  /** The right button was pressed and released on a drawn item or on empty canvas; the browser's own menu never opens on the canvas. */
  readonly contextMenu: (request: RightClick) => void;
  /** An entity was dragged and released inside the canvas; a drag that was interrupted reports nothing. */
  readonly move: (move: EntityMove) => void;
  /** An entity is being dragged (its position as it moves), or the drag ended or was interrupted (undefined). */
  readonly dragging?: (id: string, position: Position | undefined) => void;
  /** A drag was interrupted (a pin, a blur, a drop outside the canvas): the entity is back at where it was grabbed. */
  readonly dragCancelled?: (id: string, start: Position) => void;
  /** Work the renderer does after `draw` has returned (the captions) failed: the drawing stays as it is. */
  readonly failed: () => void;
  /** The canvas changed size and the camera moved to keep its centre; the move is not a person's, so it is not a `viewport` report. */
  readonly resized?: () => void;
}

export interface CanvasRenderer {
  /** Shows `viewport` at once when given; with none, the first drawing that has entities is fitted (unless the scene says it is drawn as positioned). */
  mount(container: HTMLElement | undefined, events: CanvasEvents, viewport: Viewport | undefined): void;
  /** Draws the scene: every entity where the scene puts it, never moved by the renderer on its own. `restore` is the viewport an investigation had when it was set aside: a scene that starts a new drawing (another source, or every entity replaced) shows it instead of fitting. */
  draw(scene: Scene, restore?: Viewport): void;
  /** Shows the viewport at once, with every position as it is. */
  show(viewport: Viewport): void;
  /** Shows every drawn entity; does nothing when none is drawn. With `entitiesOnly`, the aggregate nodes (what is not loaded) do not count, so the view closes in on the entities. */
  fit(entitiesOnly?: boolean): void;
  /** Shows the named drawn items, as large as they fit, in the part of the canvas that lies right of the client x `clearOfX` (the right edge of a panel over the canvas); does nothing when none of them is drawn. */
  fitAround(keys: readonly string[], clearOfX: number): void;
  /** Multiplies the zoom around the centre of the canvas, within the zoom limits. */
  zoomBy(factor: number): void;
  /** Pans so the item is at the centre of the canvas, with the zoom and every position as they are; does nothing for a key that is not drawn. */
  centerOn(key: string): void;
  /** Moves the view by this many screen pixels at the same zoom, over a moment when `animate`; a move still running is stopped where it is. */
  panBy(delta: { readonly x: number; readonly y: number }, animate: boolean): void;
  /** Stops a move of the view that is still running, where it is. */
  stopPan(): void;
  /** Where an item is on the page, as the browser's window counts it: an entity's centre, a relationship's midpoint, or with no key the centre of the canvas; undefined when the item is not drawn or nothing is mounted. */
  anchorOf(key: string | undefined): { readonly x: number; readonly y: number } | undefined;
  /** The box on the page of what is drawn for an item, without its caption: an entity's symbol, or a card with its pill; a relationship's midpoint, as a box of no size. Undefined as for `anchorOf`. */
  boxOf(key: string): Box | undefined;
  /** Moves the drawn entities to these places at once, without a drawing of a scene; a drawing leaves the entities named here where they are until `endLive`. Throws when it cannot. */
  placeLive(positions: ReadonlyMap<string, Position>): void;
  /** Lets a drawing put every entity where its scene says again. */
  endLive(): void;
  /** The drawn view as one PNG, every entity and relationship at its place with every caption and label, none of the person's marks, fitted whole within the bounds whatever the pan and zoom; the view on screen is as it was. Rejects with `SnapshotUnavailable` when nothing is drawn or nothing is mounted. */
  snapshot(bounds: SnapshotBounds): Promise<Blob>;
  describe(): DrawnCounts;
  positions(): ReadonlyMap<string, Position>;
  viewport(): Viewport;
  inspect(): Inspection;
  dispose(): void;
}

export type CreateRenderer = () => CanvasRenderer;
