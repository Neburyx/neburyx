import { createContext, useContext, type ComponentType, type ReactNode } from 'react';
import type { SourceProfile } from '@neburyx/contracts';
import type { EdgeReadStore } from '../evidence/edge-read.js';
import type { CanvasCommands } from '../canvas/canvas-commands.js';
import type { ClientState } from '../state/client-state.js';
import type { MenuTargetKind } from '../state/presentation-state.js';
import type { ExpansionControls } from './expand-context.js';
import { createStore, readable, useStoreSelector, type ReadableStore } from '../state/store.js';

export type { MenuTargetKind };

/** The groups and orders of the items the design draws, so an item lands in its place whichever feature registers it first. */
export const MENU_GROUP = {
  canvas: { view: 10, grouping: 20, layoutAndLegend: 30, export: 40 },
  node: { expand: 10, paths: 20, selection: 30, copy: 40 },
  relationship: { explain: 10, endpoints: 20, visibility: 30, copy: 40 },
  'table-entity': { open: 10, inspect: 20 },
  'table-relationship': { open: 10, inspect: 20 },
} as const;

export const MENU_ORDER = {
  canvas: { fit: 10, selectAll: 20, invertSelection: 30, showHidden: 40, leaveFocus: 50, groupAll: 10, ungroupAll: 20, layout: 10, showLegend: 20, exportView: 10 },
  node: {
    expandNeighbors: 10,
    expandByNeighborType: 20,
    expandByType: 25,
    collapse: 27,
    focusNeighborhood: 30,
    findPathsFromHere: 10,
    findPathsTo: 20,
    runPattern: 30,
    selectNeighbors: 10,
    invertSelection: 20,
    groupByType: 30,
    pinPosition: 40,
    hideFromView: 50,
    copyId: 10,
    copyProperties: 20,
    openSourceRecord: 30,
  },
  'table-entity': { showRelationships: 10, inspect: 10 },
  'table-relationship': { openFrom: 10, openTo: 20, inspect: 10 },
  relationship: { explain: 10, viewSupportingRecords: 20, highlightEndpoints: 10, selectBothEndpoints: 20, findPathsBetween: 30, hideThis: 10, hideAllOfType: 20, showOnlyType: 30, copyRelationshipId: 10, copyProperties: 20, openSourceRecord: 30 },
} as const;

/** What an item's command is given when it runs: what the menu is about, the selection at that moment, and what a command needs to act. */
export interface MenuContext {
  readonly kind: MenuTargetKind;
  /** The key of the entity or relationship the menu is about; none for the canvas menu. */
  readonly key: string | undefined;
  readonly selection: readonly string[];
  readonly state: ClientState;
  /** Absent while no renderer is running. */
  readonly canvas: CanvasCommands | undefined;
  /** What expanding a node needs; absent where the app is drawn without expansions. */
  readonly expansion?: ExpansionControls | undefined;
  /** The profile of the bound source, once it has been read. */
  readonly profile?: SourceProfile | undefined;
  /** The evidence reads the session holds, so an item can use an answer that is already there and start none. */
  readonly edgeReads?: EdgeReadStore | undefined;
  /** The menu that is open: the inspector's "…" menu is the node menu opened with the header's own items left out; absent for every other opening. */
  readonly surface?: MenuSurface | undefined;
}

type MenuSurface = 'inspector';

export type MenuItemState = 'enabled' | 'disabled' | 'hidden';

/** What a submenu's content is given: the menu context, and a function that closes the whole menu. */
export interface SubmenuProps {
  readonly context: MenuContext;
  readonly close: () => void;
}

type MenuItemBehaviour =
  /** In a row menu of the table, text a run returns is shown at the menu's foot, which stays open. */
  | { readonly run: (context: MenuContext) => void | string; readonly submenu?: never }
  /** An enabled item that opens this content beside its row; the feature that registers it draws it. */
  | { readonly submenu: ComponentType<SubmenuProps>; readonly run?: never };

export interface MenuItemShape {
  readonly id: string;
  readonly label: string | ((context: MenuContext) => string);
  /** A stand-in of the development pages, which no menu built from another menu's items lists. */
  readonly devOnly?: true;
  /** The end of the label that stays whole where a long label is cut. */
  readonly kept?: string;
  readonly icon: ReactNode;
  readonly group: number;
  readonly order: number;
  /** For a disabled item: the tag the row carries and the reason shown under it, asked each time the menu is drawn. */
  readonly disabledNote?: (context: MenuContext) => { readonly tag: string; readonly reason: string };
  /** An item that is listed only in the menu of this surface; without one it is listed wherever its kind's menu opens. */
  readonly surface?: MenuSurface;
  /** A store the item's state depends on: an open menu is drawn again when it changes. */
  readonly watches?: ReadableStore<unknown>;
  /** Called when a menu this item could be listed in opens, with what the menu is about, so a feature can bring what the item's state depends on up to date; it must be cheap and never throw. */
  readonly onMenuOpen?: (context: MenuContext) => void;
  /** The id of the registered key binding whose keys the row shows as its hint: the hint is the binding's, so it cannot name a key that does nothing. */
  readonly binding?: string;
  /** A key shown as the row's hint when no binding gives one: for a key that does what the hint says in the menu itself, such as Enter on the focused row. */
  readonly hint?: string;
  /** Enabled when not given; a function is asked each time the menu is drawn, with what the menu is about. A disabled item is shown, does nothing and never opens a submenu; a hidden item is not listed. */
  readonly state?: MenuItemState | ((context: MenuContext) => MenuItemState);
}

export type MenuItem = MenuItemShape & MenuItemBehaviour;

export function stateOf(item: MenuItemShape, context: MenuContext): MenuItemState {
  if (item.surface !== undefined && item.surface !== context.surface) return 'hidden';
  return typeof item.state === 'function' ? item.state(context) : (item.state ?? 'enabled');
}

export type RegisteredMenuItem = MenuItem & {
  readonly kind: MenuTargetKind;
  /** New each time an item is registered, also for an ID registered before. */
  readonly registration: number;
};

export class MenuItemError extends Error {
  readonly code = 'MENU_ITEM_TAKEN';

  constructor(
    readonly kind: MenuTargetKind,
    readonly itemId: string,
  ) {
    super(`MENU_ITEM_TAKEN: ${kind}/${itemId}`);
    this.name = 'MenuItemError';
  }
}

type MenuItems = ReadonlyMap<MenuTargetKind, readonly RegisteredMenuItem[]>;

export interface MenuRegistry {
  readonly view: ReadableStore<MenuItems>;
  /** Adds an item to the menu of one kind and returns the function that takes out that registration only. An ID already registered for that kind is refused. */
  register(kind: MenuTargetKind, item: MenuItem): () => void;
}

export function createMenuRegistry(): MenuRegistry {
  const store = createStore<MenuItems>(new Map());
  const registrations: Array<{ readonly token: symbol; readonly item: RegisteredMenuItem }> = [];
  let registered = 0;
  const publish = (): void => {
    const lists = new Map<MenuTargetKind, RegisteredMenuItem[]>();
    for (const { item } of registrations) lists.set(item.kind, [...(lists.get(item.kind) ?? []), item]);
    for (const list of lists.values()) list.sort((a, b) => a.group - b.group || a.order - b.order || a.registration - b.registration);
    store.setState(lists);
  };
  return {
    view: readable(store),
    register(kind, item) {
      if (registrations.some((registration) => registration.item.kind === kind && registration.item.id === item.id)) throw new MenuItemError(kind, item.id);
      const token = Symbol(item.id);
      registered += 1;
      registrations.push({ token, item: { ...item, kind, registration: registered } });
      publish();
      return () => {
        const at = registrations.findIndex((registration) => registration.token === token);
        if (at === -1) return;
        registrations.splice(at, 1);
        publish();
      };
    },
  };
}

const MenuContextProvider = createContext<MenuRegistry | undefined>(undefined);

export function MenuProvider({ registry, children }: { readonly registry: MenuRegistry; readonly children: ReactNode }) {
  return <MenuContextProvider.Provider value={registry}>{children}</MenuContextProvider.Provider>;
}

export function useMenuRegistry(): MenuRegistry {
  const registry = useContext(MenuContextProvider);
  if (registry === undefined) throw new Error('the menus are not provided');
  return registry;
}

const NONE: readonly RegisteredMenuItem[] = [];

export function useMenuItems(kind: MenuTargetKind | undefined): readonly RegisteredMenuItem[] {
  return useStoreSelector(useMenuRegistry().view, (items) => (kind === undefined ? undefined : items.get(kind))) ?? NONE;
}
