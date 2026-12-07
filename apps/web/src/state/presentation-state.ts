import type { ElementRef, FilterKind, Window } from '@neburyx/contracts';
import type { Group } from '../groups/group-model.js';
import { DEFAULT_DIRECTION, DEFAULT_LAYOUT, type LayoutDirection, type LayoutId } from './layout-choice.js';
import { StateError } from './errors.js';
import { nodeRefOfKey } from './keys.js';
import { bounded, conditionKey, isEmptyCondition, isRangeKind, MAX_CHOSEN_VALUES, NO_CONDITIONS, readBound, sameCondition, type ConditionOn, type PropertyCondition } from './property-filter.js';
import { createStore, readable, type ReadableStore } from './store.js';
import { NO_NARROWING, type TabNarrowing } from '../table/filter-model.js';
import { sameWindow, type DatedRow, type TimeFilter } from './time-window.js';

const NO_HANDOFF = { patternsPreset: undefined, patternsSaved: undefined, patternsBuiltIn: undefined } as const;

export interface Position {
  readonly x: number;
  readonly y: number;
}

export interface Viewport {
  readonly zoom: number;
  readonly x: number;
  readonly y: number;
  /** The size of the canvas the camera was taken at, when it was known; a reopen at another size moves the pan by half the difference. */
  readonly canvas?: { readonly width: number; readonly height: number };
}

/** Select is the default; Pan moves the view on a drag everywhere on empty canvas; Box select draws a box on a drag. Not saved with a view. */
export const POINTER_TOOLS = ['select', 'pan', 'box'] as const;

export type PointerTool = (typeof POINTER_TOOLS)[number];

export type MenuTargetKind = 'node' | 'relationship' | 'canvas' | 'table-entity' | 'table-relationship';

/** The context menu that is open: what it is about, and the pointer's position in the browser window when it opened. Not saved with a view. */
export interface OpenMenu {
  readonly kind: MenuTargetKind;
  readonly key: string | undefined;
  readonly x: number;
  readonly y: number;
  /** IDs of items the menu leaves out, for a menu opened beside buttons that already do what those items do. */
  readonly leaveOut?: readonly string[];
}

/** A flyout is open for the registration of a tool, so a tool taken out and registered again does not bring back a flyout that was open before. */
interface OpenTool {
  readonly id: string;
  readonly registration: number;
}

export type SearchTab = 'canvas' | 'source';
export type TableTab = 'entities' | 'relationships';

export type TableDensity = 'comfortable' | 'compact';

export type SortDirection = 'ascending' | 'descending';

/** The sort of one column of a tab of the table, by the column's ID. */
export interface TableSort {
  readonly column: string;
  readonly direction: SortDirection;
  /** The column's name as its heading gave it, so a sort dropped after its column left can still be named. */
  readonly name: string;
}

/** Each tab's sort; a tab without one lists its rows in the loaded order. */
type TableSorts = Readonly<Record<TableTab, TableSort | undefined>>;

const NO_TABLE_SORTS: TableSorts = { entities: undefined, relationships: undefined };

/** Each tab's search text and column filters; they narrow the table's rows only, never the canvas. */
type TableNarrowings = Readonly<Record<TableTab, TabNarrowing>>;

const NO_TABLE_NARROWINGS: TableNarrowings = { entities: NO_NARROWING, relationships: NO_NARROWING };

/** What a tab's rows are grouped by: their type (on the Relationships tab, the relationship's type), or a property's value, by the property's column ID. `name` is what the menu called it. */
export type TableGrouping = { readonly by: 'type'; readonly name: string } | { readonly by: 'property'; readonly column: string; readonly name: string };

/** A tab's grouping and the keys of the groups folded while it holds; a group not named is expanded. */
export interface TabGrouping {
  readonly grouping: TableGrouping;
  readonly folded: ReadonlySet<string>;
  /** The groups opened to show a row the table brought into view, which fold again once no selected item is left in them. */
  readonly opened: ReadonlySet<string>;
}

type TableGroupings = Readonly<Record<TableTab, TabGrouping | undefined>>;

const NO_TABLE_GROUPINGS: TableGroupings = { entities: undefined, relationships: undefined };

const sameGrouping = (one: TableGrouping, other: TableGrouping): boolean => one.by === other.by && (one.by === 'type' || (other.by === 'property' && one.column === other.column));

/** The Relationships tab narrowed to the relationships of one entity. `name` is the entity's title as last shown, with the mask setting it was read under; `gone` says the entity stopped being shown, and `told` that this was said. */
export interface TableDrill {
  readonly entity: string;
  readonly name: { readonly text: string; readonly mask: boolean } | undefined;
  readonly gone: boolean;
  readonly told: boolean;
}

/** The columns of each tab of the table that were turned on or off in its Columns menu, by column ID; a column not named shows as its default. */
export type TableColumnChoices = Readonly<Record<TableTab, Readonly<Record<string, boolean>>>>;

/** The types switched off in the Filters panel; a type that is not listed is on, so a type that first appears later is shown. */
export interface TypeFilter {
  readonly offEntityTypes: ReadonlySet<string>;
  readonly offRelationshipTypes: ReadonlySet<string>;
  /** The time window filtered by, when one is set. */
  readonly time?: TimeFilter | undefined;
  /** The property conditions set in the Filters panel, at most one for each property of a type. */
  readonly properties: readonly PropertyCondition[];
}

export const NO_TYPE_FILTER: TypeFilter = { offEntityTypes: new Set(), offRelationshipTypes: new Set(), properties: NO_CONDITIONS };

/** What the mapping says of the properties of one entity type or relationship type: the filterable ones, the kind declared for a property (`unknown` when none), and the personal-data ones. */
export interface MappedProperties {
  readonly filterable: readonly string[];
  readonly kinds: Readonly<Record<string, FilterKind | 'unknown'>>;
  readonly pii: readonly string[];
}

/** The properties of every mapped type, by the kind of type and the type's name. */
export interface MappedPropertySets {
  readonly entity: Readonly<Record<string, MappedProperties>>;
  readonly relationship: Readonly<Record<string, MappedProperties>>;
}

/** The entity and relationship types the mapping of the bound source names; undefined until its profile is read. */
export interface MappedTypes {
  readonly entityTypes: readonly string[];
  readonly relationshipTypes: readonly string[];
  /** The relationship rows of the mapping that have a time, which a time window can judge. */
  readonly datedRelationships?: readonly DatedRow[] | undefined;
  /** The properties of each type; when absent, a property condition is kept as it is. */
  readonly properties?: MappedPropertySets | undefined;
}

/** Whether the mapping still supports a condition: its type is mapped, the property is filterable (and not personal data for an entity type), and a kind the mapping declares is the condition's. */
function supported(condition: PropertyCondition, mapped: MappedTypes, allowPersonal = false): boolean {
  const types = condition.on === 'entity' ? mapped.entityTypes : mapped.relationshipTypes;
  if (!types.includes(condition.type)) return false;
  const held = mapped.properties?.[condition.on][condition.type];
  if (mapped.properties === undefined) return true;
  if (held === undefined || !held.filterable.includes(condition.property)) return false;
  if (condition.on === 'entity' && held.pii.includes(condition.property)) return allowPersonal;
  const declared = held.kinds[condition.property];
  if (condition.op === 'between') return declared === condition.kind;
  if (declared !== undefined && declared !== 'unknown' && isRangeKind(declared)) return false;
  return declared === undefined || declared === 'unknown' || declared === condition.kind;
}

/** Whether a condition is well formed: at most 20 different values, or bounds that read as the kind and are in order. */
function wellFormed(condition: PropertyCondition): boolean {
  if (condition.op === 'in') return condition.values.length <= MAX_CHOSEN_VALUES && new Set(condition.values).size === condition.values.length;
  const { kind, from, to } = condition;
  if (!isRangeKind(kind)) return false;
  const readFrom = from === undefined ? undefined : readBound(kind, from);
  const readTo = to === undefined ? undefined : readBound(kind, to);
  if (readFrom?.ok === false || readTo?.ok === false) return false;
  return from === undefined || to === undefined || !bounded(kind, from, to);
}

/** Where the Paths panel is to put the focus when it next shows (the first field, or the first path of its list); `serial` tells one request from the next. */
interface PathsFocus {
  readonly target: 'from' | 'list';
  readonly serial: number;
}

/** The ends handed to the Paths panel; `serial` tells one hand-over from the next. */
interface PathsHandover {
  readonly from?: ElementRef;
  readonly to?: ElementRef;
  readonly serial: number;
}

/** What the patterns library asks the panel to do with a pattern: run it, open it in the builder for a change, or open a copy of it there. */
interface PatternsHandoff {
  readonly id: string;
  readonly action: 'run' | 'change' | 'copy';
}

export interface PresentationState {
  readonly tool: PointerTool;
  /** How the loaded graph is arranged when a person lays it out, and which way a hierarchical layout runs. Part of the view that is saved. */
  readonly layout: LayoutId;
  readonly layoutDirection: LayoutDirection;
  /** Whether the force layout keeps running, so that a dragged entity pulls its neighbors. Part of the view that is saved. */
  readonly physics: boolean;
  readonly selection: ReadonlySet<string>;
  readonly positions: ReadonlyMap<string, Position>;
  readonly pins: ReadonlySet<string>;
  /** The keys of the entities hidden from the view: still loaded, not drawn. Part of the view that is saved. */
  readonly hidden: ReadonlySet<string>;
  /** The groups of loaded entities: descriptors and member keys, never a value. A member keeps its own position, pin and hidden state while grouped. Part of the view that is saved. */
  readonly groups: readonly Group[];
  /** The key of the entity the neighborhood focus is on: only it and its loaded neighbors are drawn. Session state: kept when an investigation is set aside and resumed, and not part of a saved view. */
  readonly neighborhoodFocus: string | undefined;
  /** The viewport from before the first entry into focus, put back when focus ends; present exactly while focus is on. */
  readonly focusReturn: { readonly viewport: Viewport | undefined } | undefined;
  /** What the canvas is asked to do with its view after the next drawing: fit it to what is drawn (focus was put on an entity), or show the viewport from before focus. A new object for each request, so each is served once. Not saved with a view. */
  readonly viewChange: ViewChange | undefined;
  /** The types the Filters panel has switched off: still loaded, not drawn. Part of the view that is saved. */
  readonly typeFilter: TypeFilter;
  /** The types of the mapping, which a type to switch off must be one of. Not saved with a view. */
  readonly mappedTypes: MappedTypes | undefined;
  /** The Filters panel is open; it and the Search panel are never open together. Not saved with a view, and kept when another source is bound. */
  readonly filtersOpen: boolean;
  /** The Patterns panel is open; it, the Filters panel and the Search panel are never open together. Not saved with a view, and kept when another source is bound. */
  readonly patternsOpen: boolean;
  /** The Group panel is open; it is never open together with the Filters, Search, Patterns and Paths panels. Not saved with a view, and kept when another source is bound. */
  readonly groupOpen: boolean;
  /** The Paths panel is open; like Patterns it is never open together with the Filters, Search and Patterns panels. Not saved with a view, and kept when another source is bound. */
  readonly pathsOpen: boolean;
  /** The ends the Paths panel is to take when it next shows its form: handed over by the way into the panel (the selection bar, a menu, a key), read once and cleared by the panel. An end left out is empty. Not saved with a view, and not kept when another source is bound. */
  readonly pathsHandover: PathsHandover | undefined;
  /** A request to put the focus in the Paths panel, made by a banner action outside the panel; read once and cleared by the panel. Not saved with a view. */
  readonly pathsFocus: PathsFocus | undefined;
  /** Whether the Ask panel is open: it is a panel of its own, and opening it closes the summary panel. */
  readonly askOpen: boolean;
  /** Whether the assistant panel is open: a panel of its own, beside the Ask and summary panels, of which only one is open at a time. */
  readonly assistantOpen: boolean;
  /** Whether the AI case summary panel is open: a panel of its own, and opening it closes the Ask panel. */
  readonly summaryOpen: boolean;
  /** Whether the agent's run panel is open: a panel of its own in the same place as the Ask, assistant and summary panels, of which only one is open at a time; kept when the investigation changes, as theirs is. */
  readonly agentOpen: boolean;
  /** The summary panel was opened to read the AI notes of the view, so it makes no draft by itself. */
  readonly summaryNotesOnly: boolean;
  /** The screening whose results the Screening panel shows, by its opaque ID; the panel is open while this is set, and opening it closes the Ask, assistant and summary panels. Never holds a result. */
  readonly screeningId: string | undefined;
  /** How many times the AI notes were asked for from the workspace, so that a panel that is open already opens its section again. */
  readonly summaryNotesRequests: number;
  /** The preset the Patterns panel selects when it next shows its list: handed over by the way into the panel from Home, read once and cleared by the panel, and cleared when the panel closes. Not saved with a view, and not kept when another source is bound. */
  readonly patternsPreset: string | undefined;
  /** A saved pattern the patterns library hands to the panel, with what the panel does with it. */
  readonly patternsSaved: PatternsHandoff | undefined;
  /** A built-in definition the patterns library hands to the panel, with what the panel does with it. */
  readonly patternsBuiltIn: PatternsHandoff | undefined;
  readonly panelSizes: ReadonlyMap<string, number>;
  /** A panel is collapsed under the registration number it was collapsed with, so a panel taken out and registered again opens expanded. Not saved with a view. */
  readonly collapsedPanels: ReadonlyMap<string, number>;
  /** The legend is open. Not saved with a view, and kept when another source is bound. */
  readonly legendOpen: boolean;
  /** The table drawer under the canvas, and the tab it shows. Not saved with a view, and closed when another investigation or source takes the place. */
  readonly tableOpen: boolean;
  readonly tableTab: TableTab;
  /** The table's Columns menu is open, and the columns chosen in it. Not saved with a view, and dropped when another investigation or source takes the place. */
  readonly tableColumnsOpen: boolean;
  readonly tableColumns: TableColumnChoices;
  readonly tableDensity: TableDensity;
  /** Not saved with a view, kept while the drawer is closed, and dropped when another investigation or source takes the place. */
  readonly tableDrill: TableDrill | undefined;
  /** Not saved with a view or the draft, kept while the drawer is closed, and dropped when another investigation or source takes the place. */
  readonly tableSort: TableSorts;
  /** Not saved with a view or the draft, kept while the drawer is closed, and dropped when another investigation or source takes the place. */
  readonly tableNarrowing: TableNarrowings;
  /** Not saved with a view or the draft, kept while the drawer is closed, and dropped when another investigation or source takes the place. */
  readonly tableGrouping: TableGroupings;
  /** The Search panel is open, and which of its tabs was last used. Not saved with a view, and kept when another source is bound. */
  readonly searchOpen: boolean;
  readonly searchTab: SearchTab;
  /** Counts how many times the box of the Search panel was asked for, so a key pressed while the panel is open focuses the box again. */
  readonly searchFocus: number;
  /** Whether the sheet of keyboard shortcuts is shown. */
  readonly sheetOpen: boolean;
  /** The keys of the items the scene draws that are not loaded elements (aggregate nodes), in walk order: the walk may stand on them, and select, position and pin still refuse them. */
  readonly sceneItems: readonly string[];
  /** What the drawing shows in place of each item a collapsed group keeps off it; kept by the canvas. */
  readonly standIns: ReadonlyMap<string, string>;
  /** The key of the node the Expand relationships panel is open for, and the neighbor type to have ticked when it was opened from an aggregate node; undefined when the panel is closed. Not saved with a view. */
  readonly supernodePanel: { readonly key: string; readonly neighborType?: string | undefined } | undefined;
  /** The canvas's element walk is on: the keys move a ring through the drawn elements. Not saved with a view. */
  readonly walking: boolean;
  /** The element the walk is at, or was at when it ended, until it is gone; the ring is drawn only while the walk is on. */
  readonly focused: string | undefined;
  /** What the last arrow-key move did, for screen readers, until the walk moves, the selection changes or the canvas loses the focus. */
  readonly moveNote: { readonly text: string; readonly serial: number } | undefined;
  /** Why a transient filter on a personal-data property was cleared, shown in the Filters panel until the next change of a filter. */
  readonly personalFilterNote: string | undefined;
  /** Undefined until a view was set, so that a view that was never set differs from a stored one at zoom 1. */
  readonly viewport: Viewport | undefined;
  /** The tool whose flyout is open, if any. Not saved with a view. */
  readonly openTool: OpenTool | undefined;
  readonly openMenu: OpenMenu | undefined;
}

interface ViewChange {
  readonly show: 'fit' | { readonly viewport: Viewport | undefined } | { readonly around: readonly string[]; readonly clearOfX: number };
}

const sameRows = (a: readonly DatedRow[] = [], b: readonly DatedRow[] = []): boolean => a.length === b.length && a.every((row, at) => row.type === b[at]?.type && row.from === b[at]?.from && row.to === b[at]?.to);

/** What a screen reader is told when focus ends. */
export const FOCUS_LEFT = 'Focus left.';

/** The fields that end the focus: the viewport from before it comes back, and the canvas is asked to show it. */
function endedFocus(current: PresentationState): Pick<PresentationState, 'neighborhoodFocus' | 'focusReturn' | 'viewport' | 'viewChange'> {
  const held = current.focusReturn?.viewport;
  return { neighborhoodFocus: undefined, focusReturn: undefined, viewport: held, viewChange: { show: { viewport: held } } };
}

export const INITIAL_PRESENTATION: PresentationState = {
  tool: 'select',
  layout: DEFAULT_LAYOUT,
  layoutDirection: DEFAULT_DIRECTION,
  physics: false,
  selection: new Set(),
  positions: new Map(),
  pins: new Set(),
  hidden: new Set(),
  groups: [],
  neighborhoodFocus: undefined,
  focusReturn: undefined,
  viewChange: undefined,
  typeFilter: NO_TYPE_FILTER,
  mappedTypes: undefined,
  filtersOpen: false,
  patternsOpen: false,
  pathsOpen: false,
  groupOpen: false,
  pathsHandover: undefined,
  pathsFocus: undefined,
  askOpen: false,
  assistantOpen: false,
  agentOpen: false,
  summaryOpen: false,
  summaryNotesOnly: false,
  screeningId: undefined,
  summaryNotesRequests: 0,
  patternsPreset: undefined,
  patternsSaved: undefined,
  patternsBuiltIn: undefined,
  panelSizes: new Map(),
  collapsedPanels: new Map(),
  legendOpen: false,
  tableOpen: false,
  tableTab: 'entities',
  tableColumnsOpen: false,
  tableColumns: { entities: {}, relationships: {} },
  tableDensity: 'comfortable',
  tableDrill: undefined,
  tableSort: NO_TABLE_SORTS,
  tableNarrowing: NO_TABLE_NARROWINGS,
  tableGrouping: NO_TABLE_GROUPINGS,
  searchOpen: false,
  searchTab: 'canvas',
  searchFocus: 0,
  sheetOpen: false,
  sceneItems: [],
  standIns: new Map(),
  supernodePanel: undefined,
  walking: false,
  focused: undefined,
  moveNote: undefined,
  personalFilterNote: undefined,
  viewport: undefined,
  openTool: undefined,
  openMenu: undefined,
};

/** What the investigation holds: a node key, or a node or relationship key. */
export interface KnownElements {
  readonly isNode: (key: string) => boolean;
  readonly isElement: (key: string) => boolean;
}

export interface PresentationActions {
  readonly view: ReadableStore<PresentationState>;
  setTool(tool: PointerTool): void;
  setOpenTool(open: OpenTool | undefined): void;
  setOpenMenu(open: OpenMenu | undefined): void;
  select(keys: readonly string[]): void;
  setLayout(layout: LayoutId): void;
  setLayoutDirection(direction: LayoutDirection): void;
  setPhysics(on: boolean): void;
  setPosition(key: string, position: Position): void;
  /** Stores the positions a layout run gave and asks the canvas to fit the view to what is drawn once they are drawn. */
  applyLayout(positions: ReadonlyMap<string, Position>): void;
  /** Stores the positions of several entities as one update; with `announcement` the update also carries what a screen reader is told, as a new announcement even when the text is the same as the last. */
  setPositions(positions: ReadonlyMap<string, Position>, announcement?: string): void;
  pin(keys: readonly string[]): void;
  /** Releases the named pins; keys that are not pinned are ignored. */
  unpin(keys: readonly string[]): void;
  /** Hides entities (refused for a key that is not a loaded entity), and takes them, and the keys in `alsoDeselect` (the relationships that touch them), out of the selection; the walk forgets a focus on them and a panel or menu about one closes. */
  hide(keys: readonly string[], alsoDeselect?: readonly string[]): void;
  /** Puts the focus on an entity (refused for a key that is not a loaded entity, or is hidden). `gone` holds the keys the focus sets aside (entities and the relationships that touch them): they leave the selection, the walk forgets one, and a menu or panel about one closes. The viewport from before the first entry is held: `viewport` when given (what the canvas shows), otherwise the one the store holds. */
  focusOn(key: string, gone: readonly string[], viewport?: Viewport): void;
  /** Ends the focus and puts back the viewport from before it was first set. */
  leaveFocus(): void;
  /** Replaces every group (refused for a member that is not a loaded entity); no position, pin or hidden state is written. */
  setGroups(groups: readonly Group[]): void;
  /** Collapses or expands one group. */
  toggleGroup(id: string): void;
  /** Collapses or expands every group. */
  setGroupsCollapsed(collapsed: boolean): void;
  /** Shows the named hidden entities again, and no others. */
  showHidden(keys: readonly string[]): void;
  /** Shows every hidden entity again. */
  showAllHidden(): void;
  /** Tells which types the mapping names; an off type a known mapping does not name is dropped from the filter. Undefined when no profile is known: the filter is kept as it is. */
  setMappedTypes(types: MappedTypes | undefined): void;
  /** Switches every type on again and clears every property condition; a time window is left as it is. */
  resetTypeFilter(): void;
  /** Clears every condition on a personal-data property of its entity type, and says why. */
  clearPersonalConditions(): void;
  /** Sets the condition on a property of a type, or clears it when `condition` is undefined or chooses no value. `leaving` are the keys of the items it newly filters out, which stop being selected, focused or open. */
  setPropertyCondition(identity: { readonly on: ConditionOn; readonly type: string; readonly property: string }, condition: PropertyCondition | undefined, leaving?: readonly string[]): void;
  /** Sets or clears the time window. `leaving` are the keys of the items it filters out, which stop being selected, focused or open. */
  setTimeWindow(window: Window | undefined, leaving?: readonly string[]): void;
  setFiltersOpen(open: boolean): void;
  setPatternsOpen(open: boolean): void;
  setPathsOpen(open: boolean): void;
  setGroupOpen(open: boolean): void;
  /** Opens the Paths panel with the given ends: the panel takes them once. The ends are references of loaded entities. */
  requestPaths(ends: { readonly from?: ElementRef; readonly to?: ElementRef }): void;
  clearPathsHandover(): void;
  /** Opens the Paths panel and asks it to put the focus on a field or on its list. */
  requestPathsFocus(target: 'from' | 'list'): void;
  clearPathsFocus(): void;
  setAskOpen(open: boolean): void;
  setAssistantOpen(open: boolean): void;
  setSummaryOpen(open: boolean): void;
  setAgentOpen(open: boolean): void;
  /** Opens the Screening panel for one screening ID, closing the Ask, assistant and summary panels. */
  openScreening(screeningId: string): void;
  closeScreening(): void;
  /** Opens the summary panel for the AI notes alone: no draft is made until the person asks for one. */
  openSummaryNotes(): void;
  setSummaryNotesOnly(notesOnly: boolean): void;
  setPatternsPreset(preset: string | undefined): void;
  setPatternsSaved(target: PatternsHandoff | undefined): void;
  setPatternsBuiltIn(target: PatternsHandoff | undefined): void;
  setPanelSize(panel: string, size: number): void;
  clearPanelSize(panel: string): void;
  setLegendOpen(open: boolean): void;
  setTableOpen(open: boolean): void;
  setTableTab(tab: TableTab): void;
  setTableColumnsOpen(open: boolean): void;
  setTableColumn(tab: TableTab, column: string, shown: boolean): void;
  setTableDensity(density: TableDensity): void;
  setTableDrill(drill: TableDrill | undefined): void;
  setTableSort(tab: TableTab, sort: TableSort | undefined): void;
  setTableNarrowing(tab: TableTab, narrowing: TabNarrowing): void;
  /** Groups a tab's rows, every group expanded, or removes its grouping; the grouping it holds already is kept with its folds. */
  setTableGrouping(tab: TableTab, grouping: TableGrouping | undefined): void;
  /** Folds or unfolds one group of the tab's grouping; `forSelection` unfolds it to show a row the table brought into view, to fold again later. */
  setTableGroupFolded(tab: TableTab, group: string, folded: boolean, forSelection?: boolean): void;
  setSearchOpen(open: boolean): void;
  setSearchTab(tab: SearchTab): void;
  /** Opens the Search panel, or asks an open one to focus its box again. */
  requestSearch(): void;
  setSheetOpen(open: boolean): void;
  /** Tells which scene items are drawn, in walk order; a walk standing on one that is gone is forgotten by the canvas. */
  setSceneItems(keys: readonly string[]): void;
  setStandIns(standIns: ReadonlyMap<string, string>): void;
  /** Opens the Expand relationships panel for a node of the investigation (refused for a key it does not hold), or closes it with none. */
  setSupernodePanel(open: { readonly key: string; readonly neighborType?: string | undefined } | undefined): void;
  /** Sets or clears what the last arrow-key move did. */
  announceMove(text: string | undefined): void;
  /** Starts the walk at an element, or moves it to another. */
  walkTo(key: string): void;
  /** Ends the walk, remembering where it was. */
  endWalk(): void;
  /** Forgets the element the walk was at, and keeps the walk going from the canvas itself. */
  forgetFocused(): void;
  setPanelCollapsed(panel: string, registration: number, collapsed: boolean): void;
  /** Lets go of a panel's collapsed state when that registration is taken out; the state of a newer registration of the same ID stays. */
  clearPanelCollapsed(panel: string, registration: number): void;
  /** Asks the canvas to show the named items as large as they fit, right of the client x `clearOfX`, so that a panel over the canvas does not cover them. */
  fitAround(keys: readonly string[], clearOfX: number): void;
  setViewport(viewport: Viewport): void;
}

export type PresentationSnapshot = Pick<PresentationState, 'layout' | 'layoutDirection' | 'physics' | 'selection' | 'positions' | 'pins' | 'hidden' | 'groups' | 'typeFilter' | 'neighborhoodFocus' | 'focusReturn' | 'viewport'>;

export interface PresentationStore extends PresentationActions {
  reset(): void;
  snapshot(): PresentationSnapshot;
  restore(snapshot: PresentationSnapshot): void;
  replacePins(keys: readonly string[]): void;
  /** Switches an entity type of the mapping off or on (refused with `UNKNOWN_TYPE` for another); the entities of an off type, and the keys in `alsoDeselect` (the relationships that touch them), leave the selection, and the walk, the Expand panel and a menu about one let go of it. */
  setEntityTypeOff(type: string, off: boolean, alsoDeselect?: readonly string[]): void;
  /** Switches a relationship type of the mapping off or on (refused with `UNKNOWN_TYPE` for another); `leaving` are the keys of the loaded relationships of that type, which leave the selection, and a walk or a menu on one lets go of it. */
  setRelationshipTypeOff(type: string, off: boolean, leaving?: readonly string[]): void;
  prune(): void;
}

/** An element the investigation does not hold is refused; selection may name a node or a relationship, a position or a pin only a node. */
export function createPresentationStore(known: KnownElements): PresentationStore {
  const store = createStore<PresentationState>(INITIAL_PRESENTATION);
  // the note of a cleared personal-data filter lasts until the next change of any filter
  let noteFilter: TypeFilter | undefined;
  store.subscribe(() => {
    const current = store.getState();
    if (current.personalFilterNote !== undefined && current.typeFilter !== noteFilter) store.setState({ ...current, personalFilterNote: undefined });
  });
  const requireKnown = (keys: readonly string[], test: (key: string) => boolean): void => {
    if (!keys.every(test)) throw new StateError('UNKNOWN_ELEMENT');
  };
  return {
    view: readable(store),
    setTool(tool) {
      store.setState({ ...store.getState(), tool });
    },
    setOpenTool(open) {
      store.setState({ ...store.getState(), openTool: open });
    },
    setOpenMenu(open) {
      store.setState({ ...store.getState(), openMenu: open });
    },
    select(keys) {
      requireKnown(keys, known.isElement);
      store.setState({ ...store.getState(), selection: new Set(keys), moveNote: undefined });
    },
    setPosition(key, position) {
      requireKnown([key], known.isNode);
      store.setState({ ...store.getState(), positions: new Map(store.getState().positions).set(key, position) });
    },
    setLayout(layout) {
      store.setState({ ...store.getState(), layout });
    },
    setLayoutDirection(direction) {
      store.setState({ ...store.getState(), layoutDirection: direction });
    },
    setPhysics(on) {
      store.setState({ ...store.getState(), physics: on });
    },
    applyLayout(positions) {
      requireKnown([...positions.keys()], known.isNode);
      const current = store.getState();
      store.setState({ ...current, positions: positions.size === 0 ? current.positions : new Map([...current.positions, ...positions]), viewChange: { show: 'fit' } });
    },
    setPositions(positions, announcement) {
      requireKnown([...positions.keys()], known.isNode);
      const current = store.getState();
      store.setState({ ...current, positions: new Map([...current.positions, ...positions]), ...(announcement === undefined ? {} : { moveNote: { text: announcement, serial: (current.moveNote?.serial ?? 0) + 1 } }) });
    },
    pin(keys) {
      requireKnown(keys, known.isNode);
      store.setState({ ...store.getState(), pins: new Set([...store.getState().pins, ...keys]) });
    },
    unpin(keys) {
      const { pins } = store.getState();
      const released = keys.filter((key) => pins.has(key));
      if (released.length === 0) return;
      store.setState({ ...store.getState(), pins: new Set([...pins].filter((key) => !released.includes(key))) });
    },
    hide(keys, alsoDeselect = []) {
      requireKnown(keys, known.isNode);
      const current = store.getState();
      const gone = new Set([...keys, ...alsoDeselect]);
      const focusGone = current.focused !== undefined && gone.has(current.focused);
      const endsFocus = current.neighborhoodFocus !== undefined && gone.has(current.neighborhoodFocus);
      store.setState({
        ...current,
        ...(endsFocus ? endedFocus(current) : {}),
        hidden: new Set([...current.hidden, ...keys]),
        selection: new Set([...current.selection].filter((key) => !gone.has(key))),
        focused: focusGone ? undefined : current.focused,
        supernodePanel: current.supernodePanel !== undefined && gone.has(current.supernodePanel.key) ? undefined : current.supernodePanel,
        openMenu: current.openMenu?.key !== undefined && gone.has(current.openMenu.key) ? undefined : current.openMenu,
        moveNote: undefined,
      });
    },
    focusOn(key, gone, shown) {
      requireKnown([key], known.isNode);
      const current = store.getState();
      if (current.hidden.has(key)) throw new StateError('UNKNOWN_ELEMENT');
      const leaving = new Set(gone);
      store.setState({
        ...current,
        neighborhoodFocus: key,
        focusReturn: current.focusReturn ?? { viewport: shown ?? current.viewport },
        viewChange: { show: 'fit' },
        selection: new Set([...current.selection].filter((candidate) => !leaving.has(candidate))),
        focused: current.focused !== undefined && leaving.has(current.focused) ? undefined : current.focused,
        supernodePanel: current.supernodePanel !== undefined && leaving.has(current.supernodePanel.key) ? undefined : current.supernodePanel,
        openMenu: current.openMenu?.key !== undefined && leaving.has(current.openMenu.key) ? undefined : current.openMenu,
        moveNote: undefined,
      });
    },
    leaveFocus() {
      const current = store.getState();
      if (current.neighborhoodFocus === undefined) return;
      store.setState({ ...current, ...endedFocus(current) });
    },
    showHidden(keys) {
      const current = store.getState();
      if (!keys.some((key) => current.hidden.has(key))) return;
      store.setState({ ...current, hidden: new Set([...current.hidden].filter((key) => !keys.includes(key))) });
    },
    setGroups(groups) {
      requireKnown(groups.flatMap((group) => group.members), known.isNode);
      store.setState({ ...store.getState(), groups: groups.map((group) => ({ ...group, members: [...group.members] })) });
    },
    toggleGroup(id) {
      const current = store.getState();
      if (!current.groups.some((group) => group.id === id)) return;
      store.setState({ ...current, groups: current.groups.map((group) => (group.id === id ? { ...group, collapsed: !group.collapsed } : group)) });
    },
    setGroupsCollapsed(collapsed) {
      const current = store.getState();
      if (current.groups.every((group) => group.collapsed === collapsed)) return;
      store.setState({ ...current, groups: current.groups.map((group) => ({ ...group, collapsed })) });
    },
    showAllHidden() {
      if (store.getState().hidden.size === 0) return;
      store.setState({ ...store.getState(), hidden: new Set() });
    },
    setEntityTypeOff(type, off, alsoDeselect = []) {
      const current = store.getState();
      if (current.mappedTypes === undefined || !current.mappedTypes.entityTypes.includes(type)) throw new StateError('UNKNOWN_TYPE');
      if (current.typeFilter.offEntityTypes.has(type) === off) return;
      const offEntityTypes = new Set(current.typeFilter.offEntityTypes);
      if (off) offEntityTypes.add(type);
      else offEntityTypes.delete(type);
      const typeFilter = { ...current.typeFilter, offEntityTypes };
      if (!off) {
        store.setState({ ...current, typeFilter });
        return;
      }
      const gone = (key: string): boolean => nodeRefOfKey(key)?.entityType === type || alsoDeselect.includes(key);
      const endsFocus = current.neighborhoodFocus !== undefined && gone(current.neighborhoodFocus);
      store.setState({
        ...current,
        ...(endsFocus ? endedFocus(current) : {}),
        typeFilter,
        selection: new Set([...current.selection].filter((key) => !gone(key))),
        focused: current.focused !== undefined && gone(current.focused) ? undefined : current.focused,
        supernodePanel: current.supernodePanel !== undefined && gone(current.supernodePanel.key) ? undefined : current.supernodePanel,
        openMenu: current.openMenu?.key !== undefined && gone(current.openMenu.key) ? undefined : current.openMenu,
        moveNote: endsFocus ? { text: FOCUS_LEFT, serial: (current.moveNote?.serial ?? 0) + 1 } : undefined,
      });
    },
    setRelationshipTypeOff(type, off, leaving = []) {
      const current = store.getState();
      if (current.mappedTypes === undefined || !current.mappedTypes.relationshipTypes.includes(type)) throw new StateError('UNKNOWN_TYPE');
      if (current.typeFilter.offRelationshipTypes.has(type) === off) return;
      const offRelationshipTypes = new Set(current.typeFilter.offRelationshipTypes);
      if (off) offRelationshipTypes.add(type);
      else offRelationshipTypes.delete(type);
      const typeFilter = { ...current.typeFilter, offRelationshipTypes };
      if (!off) {
        store.setState({ ...current, typeFilter });
        return;
      }
      const gone = new Set(leaving);
      store.setState({
        ...current,
        typeFilter,
        selection: new Set([...current.selection].filter((key) => !gone.has(key))),
        focused: current.focused !== undefined && gone.has(current.focused) ? undefined : current.focused,
        openMenu: current.openMenu?.key !== undefined && gone.has(current.openMenu.key) ? undefined : current.openMenu,
        moveNote: undefined,
      });
    },
    setMappedTypes(mappedTypes) {
      const current = store.getState();
      const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((item, at) => item === b[at]);
      if (current.mappedTypes === mappedTypes || (current.mappedTypes !== undefined && mappedTypes !== undefined && same(current.mappedTypes.entityTypes, mappedTypes.entityTypes) && same(current.mappedTypes.relationshipTypes, mappedTypes.relationshipTypes) && sameRows(current.mappedTypes.datedRelationships, mappedTypes.datedRelationships) && JSON.stringify(current.mappedTypes.properties) === JSON.stringify(mappedTypes.properties))) return;
      if (mappedTypes === undefined) {
        store.setState({ ...current, mappedTypes });
        return;
      }
      const offEntityTypes = new Set([...current.typeFilter.offEntityTypes].filter((type) => mappedTypes.entityTypes.includes(type)));
      const offRelationshipTypes = new Set([...current.typeFilter.offRelationshipTypes].filter((type) => mappedTypes.relationshipTypes.includes(type)));
      const properties = current.typeFilter.properties.filter((condition) => supported(condition, mappedTypes));
      const kept = offEntityTypes.size === current.typeFilter.offEntityTypes.size && offRelationshipTypes.size === current.typeFilter.offRelationshipTypes.size && properties.length === current.typeFilter.properties.length;
      const time = current.typeFilter.time === undefined ? undefined : { window: current.typeFilter.time.window, rows: mappedTypes.datedRelationships ?? [] };
      store.setState({ ...current, mappedTypes, typeFilter: kept && time === current.typeFilter.time ? current.typeFilter : { offEntityTypes, offRelationshipTypes, time, properties: kept ? current.typeFilter.properties : properties.length === 0 ? NO_CONDITIONS : properties } });
    },
    resetTypeFilter() {
      const { typeFilter } = store.getState();
      if (typeFilter.offEntityTypes.size === 0 && typeFilter.offRelationshipTypes.size === 0 && typeFilter.properties.length === 0) return;
      store.setState({ ...store.getState(), personalFilterNote: undefined, typeFilter: typeFilter.time === undefined ? NO_TYPE_FILTER : { ...NO_TYPE_FILTER, time: typeFilter.time } });
    },
    clearPersonalConditions() {
      const current = store.getState();
      const personalNow = (held: PropertyCondition): boolean => held.on === 'entity' && (current.mappedTypes?.properties?.entity[held.type]?.pii.includes(held.property) ?? false);
      const cleared = current.typeFilter.properties.filter(personalNow);
      if (cleared.length === 0) return;
      const rest = current.typeFilter.properties.filter((held) => !personalNow(held));
      const text = `${cleared.map((held) => `Filter on ${held.property}`).join(', ')} cleared: masking is on.`;
      noteFilter = { ...current.typeFilter, properties: rest.length === 0 ? NO_CONDITIONS : rest };
      store.setState({ ...current, typeFilter: noteFilter, personalFilterNote: text, moveNote: { text, serial: (current.moveNote?.serial ?? 0) + 1 } });
    },
    setPropertyCondition(identity, condition, leaving = []) {
      const current = store.getState();
      const { mappedTypes } = current;
      const key = conditionKey(identity);
      const others = current.typeFilter.properties.filter((held) => conditionKey(held) !== key);
      if (condition === undefined || isEmptyCondition(condition)) {
        if (others.length === current.typeFilter.properties.length) return;
        store.setState({ ...current, personalFilterNote: undefined, typeFilter: { ...current.typeFilter, properties: others.length === 0 ? NO_CONDITIONS : others } });
        return;
      }
      if (conditionKey(condition) !== key) throw new StateError('INVALID_CONDITION');
      if (mappedTypes === undefined || !(identity.on === 'entity' ? mappedTypes.entityTypes : mappedTypes.relationshipTypes).includes(identity.type)) throw new StateError('UNKNOWN_TYPE');
      if (!wellFormed(condition) || !supported(condition, mappedTypes, true) || mappedTypes.properties === undefined) throw new StateError('INVALID_CONDITION');
      const held = current.typeFilter.properties.find((candidate) => conditionKey(candidate) === key);
      if (held !== undefined && sameCondition(held, condition)) return;
      const gone = new Set(leaving);
      const endsFocus = current.neighborhoodFocus !== undefined && gone.has(current.neighborhoodFocus);
      store.setState({
        ...current,
        ...(endsFocus ? endedFocus(current) : {}),
        personalFilterNote: undefined,
        typeFilter: { ...current.typeFilter, properties: [...others, condition] },
        selection: new Set([...current.selection].filter((candidate) => !gone.has(candidate))),
        focused: current.focused !== undefined && gone.has(current.focused) ? undefined : current.focused,
        supernodePanel: current.supernodePanel !== undefined && gone.has(current.supernodePanel.key) ? undefined : current.supernodePanel,
        openMenu: current.openMenu?.key !== undefined && gone.has(current.openMenu.key) ? undefined : current.openMenu,
        moveNote: endsFocus ? { text: FOCUS_LEFT, serial: (current.moveNote?.serial ?? 0) + 1 } : undefined,
      });
    },
    setTimeWindow(window, leaving = []) {
      const current = store.getState();
      const held = current.typeFilter.time?.window;
      if (window === undefined ? held === undefined : held !== undefined && sameWindow(window, held)) return;
      const time = window === undefined ? undefined : { window, rows: current.mappedTypes?.datedRelationships ?? [] };
      const typeFilter = { ...current.typeFilter, time };
      const gone = new Set(leaving);
      const endsFocus = current.neighborhoodFocus !== undefined && gone.has(current.neighborhoodFocus);
      store.setState({
        ...current,
        ...(endsFocus ? endedFocus(current) : {}),
        typeFilter,
        selection: new Set([...current.selection].filter((key) => !gone.has(key))),
        focused: current.focused !== undefined && gone.has(current.focused) ? undefined : current.focused,
        supernodePanel: current.supernodePanel !== undefined && gone.has(current.supernodePanel.key) ? undefined : current.supernodePanel,
        openMenu: current.openMenu?.key !== undefined && gone.has(current.openMenu.key) ? undefined : current.openMenu,
        moveNote: endsFocus ? { text: FOCUS_LEFT, serial: (current.moveNote?.serial ?? 0) + 1 } : undefined,
      });
    },
    setFiltersOpen(filtersOpen) {
      if (store.getState().filtersOpen === filtersOpen) return;
      store.setState({ ...store.getState(), filtersOpen, ...(filtersOpen ? { searchOpen: false, patternsOpen: false, ...NO_HANDOFF, pathsOpen: false, groupOpen: false } : {}) });
    },
    setPatternsOpen(patternsOpen) {
      if (store.getState().patternsOpen === patternsOpen) return;
      store.setState({ ...store.getState(), patternsOpen, ...(patternsOpen ? { searchOpen: false, filtersOpen: false, pathsOpen: false, groupOpen: false } : NO_HANDOFF) });
    },
    setGroupOpen(groupOpen) {
      if (store.getState().groupOpen === groupOpen) return;
      store.setState({ ...store.getState(), groupOpen, ...(groupOpen ? { searchOpen: false, filtersOpen: false, patternsOpen: false, ...NO_HANDOFF, pathsOpen: false } : {}) });
    },
    setPathsOpen(pathsOpen) {
      if (store.getState().pathsOpen === pathsOpen) return;
      store.setState({ ...store.getState(), pathsOpen, ...(pathsOpen ? { searchOpen: false, filtersOpen: false, patternsOpen: false, ...NO_HANDOFF, groupOpen: false } : {}) });
    },
    requestPaths(ends) {
      const current = store.getState();
      store.setState({ ...current, pathsOpen: true, searchOpen: false, filtersOpen: false, patternsOpen: false, ...NO_HANDOFF, groupOpen: false, pathsHandover: { ...ends, serial: (current.pathsHandover?.serial ?? 0) + 1 } });
    },
    requestPathsFocus(target) {
      const current = store.getState();
      store.setState({ ...current, pathsOpen: true, searchOpen: false, filtersOpen: false, patternsOpen: false, ...NO_HANDOFF, pathsFocus: { target, serial: (current.pathsFocus?.serial ?? 0) + 1 } });
    },
    clearPathsFocus() {
      if (store.getState().pathsFocus === undefined) return;
      store.setState({ ...store.getState(), pathsFocus: undefined });
    },
    clearPathsHandover() {
      if (store.getState().pathsHandover === undefined) return;
      store.setState({ ...store.getState(), pathsHandover: undefined });
    },
    setSummaryOpen(summaryOpen) {
      if (store.getState().summaryOpen === summaryOpen && !store.getState().summaryNotesOnly) return;
      store.setState({ ...store.getState(), summaryOpen, summaryNotesOnly: false, ...(summaryOpen ? { assistantOpen: false, agentOpen: false, screeningId: undefined } : {}) });
    },
    openSummaryNotes() {
      store.setState({ ...store.getState(), summaryOpen: true, assistantOpen: false, agentOpen: false, screeningId: undefined, summaryNotesOnly: true, summaryNotesRequests: store.getState().summaryNotesRequests + 1 });
    },
    setSummaryNotesOnly(summaryNotesOnly) {
      if (store.getState().summaryNotesOnly === summaryNotesOnly) return;
      store.setState({ ...store.getState(), summaryNotesOnly });
    },
    setAskOpen(askOpen) {
      if (store.getState().askOpen === askOpen) return;
      store.setState({ ...store.getState(), askOpen, ...(askOpen ? { assistantOpen: false, agentOpen: false, screeningId: undefined } : {}) });
    },
    setAssistantOpen(assistantOpen) {
      if (store.getState().assistantOpen === assistantOpen) return;
      store.setState({ ...store.getState(), assistantOpen, ...(assistantOpen ? { askOpen: false, summaryOpen: false, summaryNotesOnly: false, agentOpen: false, screeningId: undefined } : {}) });
    },
    setAgentOpen(agentOpen) {
      if (store.getState().agentOpen === agentOpen) return;
      store.setState({ ...store.getState(), agentOpen, ...(agentOpen ? { askOpen: false, assistantOpen: false, summaryOpen: false, summaryNotesOnly: false, screeningId: undefined } : {}) });
    },
    openScreening(screeningId) {
      if (store.getState().screeningId === screeningId) return;
      store.setState({ ...store.getState(), screeningId, askOpen: false, assistantOpen: false, summaryOpen: false, summaryNotesOnly: false, agentOpen: false });
    },
    closeScreening() {
      if (store.getState().screeningId === undefined) return;
      store.setState({ ...store.getState(), screeningId: undefined });
    },
    setPatternsPreset(patternsPreset) {
      if (store.getState().patternsPreset === patternsPreset) return;
      store.setState({ ...store.getState(), ...(patternsPreset === undefined ? {} : NO_HANDOFF), patternsPreset });
    },
    setPatternsSaved(patternsSaved) {
      if (store.getState().patternsSaved === patternsSaved) return;
      store.setState({ ...store.getState(), ...(patternsSaved === undefined ? {} : NO_HANDOFF), patternsSaved });
    },
    setPatternsBuiltIn(patternsBuiltIn) {
      if (store.getState().patternsBuiltIn === patternsBuiltIn) return;
      store.setState({ ...store.getState(), ...(patternsBuiltIn === undefined ? {} : NO_HANDOFF), patternsBuiltIn });
    },
    replacePins(keys) {
      requireKnown(keys, known.isNode);
      store.setState({ ...store.getState(), pins: new Set(keys) });
    },
    setPanelSize(panel, size) {
      if (!Number.isFinite(size) || size <= 0) throw new StateError('INVALID_PANEL_SIZE');
      store.setState({ ...store.getState(), panelSizes: new Map(store.getState().panelSizes).set(panel, Math.max(1, Math.round(size))) });
    },
    setLegendOpen(legendOpen) {
      if (store.getState().legendOpen === legendOpen) return;
      store.setState({ ...store.getState(), legendOpen });
    },
    setTableOpen(tableOpen) {
      if (store.getState().tableOpen === tableOpen) return;
      store.setState({ ...store.getState(), tableOpen, ...(tableOpen ? {} : { tableColumnsOpen: false }) });
    },
    setTableTab(tableTab) {
      if (store.getState().tableTab === tableTab) return;
      store.setState({ ...store.getState(), tableTab });
    },
    setTableColumnsOpen(tableColumnsOpen) {
      if (store.getState().tableColumnsOpen === tableColumnsOpen) return;
      store.setState({ ...store.getState(), tableColumnsOpen });
    },
    setTableColumn(tab, column, shown) {
      const current = store.getState().tableColumns;
      if (current[tab][column] === shown) return;
      store.setState({ ...store.getState(), tableColumns: { ...current, [tab]: { ...current[tab], [column]: shown } } });
    },
    setTableDrill(tableDrill) {
      store.setState({ ...store.getState(), tableDrill });
    },
    setTableSort(tab, sort) {
      const current = store.getState().tableSort;
      if (current[tab] === sort) return;
      store.setState({ ...store.getState(), tableSort: { ...current, [tab]: sort } });
    },
    setTableNarrowing(tab, narrowing) {
      const current = store.getState().tableNarrowing;
      if (current[tab] === narrowing) return;
      store.setState({ ...store.getState(), tableNarrowing: { ...current, [tab]: narrowing } });
    },
    setTableGrouping(tab, grouping) {
      const current = store.getState().tableGrouping;
      const held = current[tab];
      if (grouping === undefined ? held === undefined : held !== undefined && sameGrouping(held.grouping, grouping)) return;
      store.setState({ ...store.getState(), tableGrouping: { ...current, [tab]: grouping === undefined ? undefined : { grouping, folded: new Set<string>(), opened: new Set<string>() } } });
    },
    setTableGroupFolded(tab, group, folded, forSelection = false) {
      const current = store.getState().tableGrouping;
      const held = current[tab];
      const opening = forSelection && !folded;
      if (held === undefined || (held.folded.has(group) === folded && held.opened.has(group) === opening)) return;
      const next = new Set(held.folded);
      if (folded) next.add(group);
      else next.delete(group);
      const opened = new Set(held.opened);
      if (opening) opened.add(group);
      else opened.delete(group);
      store.setState({ ...store.getState(), tableGrouping: { ...current, [tab]: { ...held, folded: next, opened } } });
    },
    setTableDensity(tableDensity) {
      if (store.getState().tableDensity === tableDensity) return;
      store.setState({ ...store.getState(), tableDensity });
    },
    setSearchOpen(searchOpen) {
      if (store.getState().searchOpen === searchOpen) return;
      store.setState({ ...store.getState(), searchOpen, ...(searchOpen ? { filtersOpen: false, patternsOpen: false, ...NO_HANDOFF, pathsOpen: false, groupOpen: false } : {}) });
    },
    setSearchTab(searchTab) {
      if (store.getState().searchTab === searchTab) return;
      store.setState({ ...store.getState(), searchTab });
    },
    requestSearch() {
      const current = store.getState();
      store.setState({ ...current, searchOpen: true, filtersOpen: false, patternsOpen: false, ...NO_HANDOFF, pathsOpen: false, searchFocus: current.searchFocus + 1 });
    },
    setSheetOpen(sheetOpen) {
      if (store.getState().sheetOpen === sheetOpen) return;
      store.setState({ ...store.getState(), sheetOpen });
    },
    walkTo(key) {
      requireKnown([key], (candidate) => known.isElement(candidate) || store.getState().sceneItems.includes(candidate) || [...store.getState().standIns.values()].includes(candidate));
      const current = store.getState();
      if (current.walking && current.focused === key) return;
      store.setState({ ...current, walking: true, focused: key, moveNote: undefined });
    },
    announceMove(text) {
      const current = store.getState();
      if (text === undefined && current.moveNote === undefined) return;
      store.setState({ ...current, moveNote: text === undefined ? undefined : { text, serial: (current.moveNote?.serial ?? 0) + 1 } });
    },
    endWalk() {
      if (!store.getState().walking) return;
      store.setState({ ...store.getState(), walking: false });
    },
    forgetFocused() {
      if (store.getState().focused === undefined) return;
      store.setState({ ...store.getState(), focused: undefined });
    },
    clearPanelCollapsed(panel, registration) {
      if (store.getState().collapsedPanels.get(panel) !== registration) return;
      const collapsedPanels = new Map(store.getState().collapsedPanels);
      collapsedPanels.delete(panel);
      store.setState({ ...store.getState(), collapsedPanels });
    },
    clearPanelSize(panel) {
      if (!store.getState().panelSizes.has(panel)) return;
      const panelSizes = new Map(store.getState().panelSizes);
      panelSizes.delete(panel);
      store.setState({ ...store.getState(), panelSizes });
    },
    setPanelCollapsed(panel, registration, collapsed) {
      const collapsedPanels = new Map(store.getState().collapsedPanels);
      if (collapsed) collapsedPanels.set(panel, registration);
      else collapsedPanels.delete(panel);
      store.setState({ ...store.getState(), collapsedPanels });
    },
    setStandIns(standIns) {
      const held = store.getState().standIns;
      if (held.size === standIns.size && [...standIns].every(([key, value]) => held.get(key) === value)) return;
      store.setState({ ...store.getState(), standIns });
    },
    setSceneItems(keys) {
      const held = store.getState().sceneItems;
      if (held.length === keys.length && held.every((key, at) => key === keys[at])) return;
      store.setState({ ...store.getState(), sceneItems: keys });
    },
    setSupernodePanel(open) {
      if (open !== undefined) requireKnown([open.key], known.isNode);
      store.setState({ ...store.getState(), supernodePanel: open });
    },
    fitAround(keys, clearOfX) {
      store.setState({ ...store.getState(), viewChange: { show: { around: keys, clearOfX } } });
    },
    setViewport(viewport) {
      if (![viewport.zoom, viewport.x, viewport.y].every(Number.isFinite)) throw new StateError('INVALID_VIEWPORT');
      if (viewport.canvas !== undefined && ![viewport.canvas.width, viewport.canvas.height].every((side) => Number.isFinite(side) && side > 0)) throw new StateError('INVALID_VIEWPORT');
      store.setState({ ...store.getState(), viewport });
    },
    prune() {
      const current = store.getState();
      const selection = [...current.selection].filter(known.isElement);
      const positions = [...current.positions].filter(([key]) => known.isNode(key));
      const pins = [...current.pins].filter(known.isNode);
      const hidden = [...current.hidden].filter(known.isNode);
      const groups = current.groups.map((group) => ({ ...group, members: group.members.filter(known.isNode) })).filter((group) => group.members.length > 0);
      const groupsSame = groups.length === current.groups.length && groups.every((group, at) => group.members.length === current.groups[at]?.members.length);
      const focused = current.focused !== undefined && (known.isElement(current.focused) || current.sceneItems.includes(current.focused) || [...current.standIns.values()].includes(current.focused)) ? current.focused : undefined;
      const supernodePanel = current.supernodePanel !== undefined && known.isNode(current.supernodePanel.key) ? current.supernodePanel : undefined;
      const focusLost = current.neighborhoodFocus !== undefined && !known.isNode(current.neighborhoodFocus);
      if (!focusLost && selection.length === current.selection.size && positions.length === current.positions.size && pins.length === current.pins.size && hidden.length === current.hidden.size && groupsSame && focused === current.focused && supernodePanel === current.supernodePanel) return;
      store.setState({
        ...current,
        ...(focusLost ? { ...endedFocus(current), moveNote: { text: FOCUS_LEFT, serial: (current.moveNote?.serial ?? 0) + 1 } } : {}),
        selection: new Set(selection),
        positions: new Map(positions),
        pins: new Set(pins),
        hidden: new Set(hidden),
        groups: groupsSame ? current.groups : groups,
        focused,
        supernodePanel,
      });
    },
    snapshot() {
      const { layout, layoutDirection, physics, selection, positions, pins, hidden, groups, typeFilter, neighborhoodFocus, focusReturn, viewport } = store.getState();
      return { layout, layoutDirection, physics, selection, positions, pins, hidden, groups, typeFilter, neighborhoodFocus, focusReturn, viewport };
    },
    restore(snapshot) {
      store.setState({ ...store.getState(), ...snapshot, screeningId: undefined, walking: false, focused: undefined, moveNote: undefined, openMenu: undefined, tableOpen: false, tableTab: 'entities', tableColumnsOpen: false, tableDrill: undefined, tableSort: NO_TABLE_SORTS, tableNarrowing: NO_TABLE_NARROWINGS, tableGrouping: NO_TABLE_GROUPINGS });
    },
    reset() {
      const { tool, panelSizes, collapsedPanels, legendOpen, searchOpen, searchTab, searchFocus, sheetOpen, filtersOpen, patternsOpen, pathsOpen, groupOpen, askOpen, assistantOpen, summaryOpen, agentOpen, summaryNotesOnly, summaryNotesRequests, mappedTypes } = store.getState();
      store.setState({ ...INITIAL_PRESENTATION, tool, panelSizes, collapsedPanels, legendOpen, searchOpen, searchTab, searchFocus, sheetOpen, filtersOpen, patternsOpen, pathsOpen, groupOpen, askOpen, assistantOpen, summaryOpen, agentOpen, summaryNotesOnly, summaryNotesRequests, mappedTypes });
    },
  };
}
