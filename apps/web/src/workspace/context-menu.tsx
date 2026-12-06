import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useEdgeReadStore } from '../evidence/edge-read.js';
import { useCanvasCommands } from '../canvas/canvas-commands.js';
import { useProfile } from '../canvas/profile-context.js';
import { useClientState } from '../state/context.js';
import { useDisplayGraph } from '../canvas/use-display-graph.js';
import { drawnKeys } from '../state/loaded-graph.js';
import type { OpenMenu } from '../state/presentation-state.js';
import { useStoreSelector } from '../state/store.js';
import { useExpansionControls } from './expand-context.js';
import { useKeyBindings } from './key-binding-registry.js';
import { menuHeader } from './menu-header.js';
import { placeGrown, placeMenu, type Placement } from './menu-placement.js';
import { stateOf, useMenuItems, type MenuContext, type RegisteredMenuItem } from './menu-registry.js';
import { useSelectionActionsWhenProvided } from './selection-actions.js';
import { rowMenuItems, rowMenuTargets } from '../table/row-menu-items.js';
import { Submenu } from './menu-submenu.js';
import { MenuNameTip, useKeyboardLast } from './menu-name-tip.js';

const CANVAS_MENU_NAME = 'Canvas';
const SUBMENU_STOPS = 'button:not([disabled]), [tabindex="0"]';
const ROWS = ':scope > .menu-panel > [role="menuitem"]';

interface SubmenuOpen {
  readonly menu: OpenMenu;
  readonly id: string;
  readonly registration: number;
  readonly row: HTMLElement;
  readonly takeFocus: boolean;
  /** Whether the focus the submenu takes shows its ring: not when a pointer opened it. */
  readonly ring: boolean;
}

/** The tag and the reason of a disabled row: the reason stays part of the row, so it is read with the name. */
function MenuNote({ note }: { readonly note: { readonly tag: string; readonly reason: string } }) {
  return (
    <>
      <span className="menu-tag">{note.tag}</span>
      <span className="menu-reason">{note.reason}</span>
    </>
  );
}

export function ContextMenu() {
  const state = useClientState();
  const canvas = useCanvasCommands();
  const expansion = useExpansionControls();
  const open = useStoreSelector(state.presentation.view, (current) => current.openMenu);
  const registered = useMenuItems(open?.kind);
  const relationshipItems = useMenuItems('relationship');
  const actions = useSelectionActionsWhenProvided();
  const selection = useStoreSelector(state.presentation.view, (current) => current.selection);
  const graph = useDisplayGraph();
  const leaveOut = open?.leaveOut;
  const rowMenu = open?.kind === 'table-entity' || open?.kind === 'table-relationship' ? open : undefined;
  const targets = useMemo(() => {
    if (rowMenu === undefined) return undefined;
    const drawn = drawnKeys(graph);
    return rowMenuTargets(rowMenu, [...selection].filter((key) => drawn.has(key)));
  }, [rowMenu, graph, selection]);
  const items = useMemo(() => {
    if (rowMenu !== undefined && targets !== undefined) return rowMenuItems(rowMenu, targets, { own: registered, actions, relationship: relationshipItems });
    return leaveOut === undefined ? registered : registered.filter((item) => !leaveOut.includes(item.id));
  }, [rowMenu, targets, registered, actions, relationshipItems, leaveOut]);
  const profile = useProfile();
  const edgeReads = useEdgeReadStore();
  const bindings = useKeyBindings();
  const headingId = useId();
  const targetGone = open !== undefined && open.key !== undefined && !drawnKeys(graph).has(open.key);
  const shown = targetGone ? undefined : open;
  const root = useRef<HTMLDivElement>(null);
  const keyboardLast = useKeyboardLast();
  const openedByKeyboard = useMemo(() => open !== undefined && keyboardLast.current, [open, keyboardLast]);
  const returnTo = useRef<HTMLElement | null>(null);
  const focusedFor = useRef<OpenMenu | undefined>(undefined);
  const [placement, setPlacement] = useState<Placement | undefined>(undefined);
  const [, remeasure] = useState(0);
  const [submenuOpen, setSubmenuOpen] = useState<SubmenuOpen | undefined>(undefined);
  // what an item of a row menu answered, shown at the foot of that opening of the menu
  const [foot, setFoot] = useState<{ readonly menu: OpenMenu; readonly text: string } | undefined>(undefined);
  const contextFor = (menu: OpenMenu): MenuContext => ({ ...(menu.leaveOut === undefined ? {} : { surface: 'inspector' as const }), kind: menu.kind, key: menu.key, selection: targets ?? [...state.presentation.view.getState().selection], state, canvas, expansion, profile, edgeReads });
  const parent = submenuOpen === undefined || submenuOpen.menu !== shown ? undefined : items.find((item) => item.id === submenuOpen.id && item.registration === submenuOpen.registration && item.submenu !== undefined && stateOf(item, contextFor(submenuOpen.menu)) === 'enabled');
  const activeSubmenu = parent === undefined || submenuOpen === undefined ? undefined : { item: parent, row: submenuOpen.row, takeFocus: submenuOpen.takeFocus, ring: submenuOpen.ring };
  const pointerDown = useRef(false);
  const activeNow = useRef(activeSubmenu);
  activeNow.current = activeSubmenu;
  const lastSubmenuRow = useRef<HTMLElement | undefined>(undefined);
  const isOpen = shown !== undefined;
  const placed = placement !== undefined;

  const restoreFocus = (): void => {
    const target = returnTo.current;
    returnTo.current = null;
    if (target !== null && target.isConnected) target.focus();
  };
  const closeMenu = (restore: boolean): void => {
    state.presentation.setOpenMenu(undefined);
    if (restore) restoreFocus();
  };
  const focusFirstRow = (): void => {
    const panel = root.current?.querySelector<HTMLElement>(':scope > .menu-panel');
    const rows = [...(root.current?.querySelectorAll<HTMLElement>(ROWS) ?? [])];
    (rows.find((row) => row.getAttribute('aria-disabled') !== 'true') ?? rows[0] ?? panel)?.focus();
  };

  const [, redraw] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const stops = registered.flatMap((item) => (item.watches === undefined ? [] : [item.watches.subscribe(redraw)]));
    return () => stops.forEach((stop) => stop());
  }, [registered]);
  const openedFor = useRef<OpenMenu | undefined>(undefined);
  useEffect(() => {
    if (open === undefined || openedFor.current === open) return;
    openedFor.current = open;
    const context = contextFor(open);
    for (const item of registered) {
      if (item.onMenuOpen === undefined || (item.surface !== undefined && item.surface !== context.surface)) continue;
      // one item that throws must not break the menu or the items after it
      try {
        item.onMenuOpen(context);
      } catch {
        // the web client has no logger; the item simply is not brought up to date
      }
    }
    // once per opening: the registered list and the context are read as they are at that moment
  }, [open]);
  useEffect(() => {
    if (open !== undefined && targetGone && state.presentation.view.getState().openMenu === open) state.presentation.setOpenMenu(undefined);
  }, [open, targetGone, state]);
  useEffect(() => {
    if (submenuOpen !== undefined && activeSubmenu === undefined) setSubmenuOpen(undefined);
  });
  useLayoutEffect(() => {
    if (!isOpen) return undefined;
    returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      focusedFor.current = undefined;
    };
  }, [isOpen]);
  useLayoutEffect(() => {
    const holder = root.current;
    if (shown === undefined || holder === null) {
      if (placement !== undefined) setPlacement(undefined);
      return;
    }
    const size = holder.getBoundingClientRect();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const next = foot?.menu === shown && placement !== undefined ? placeGrown(placement, size, viewport) : placeMenu({ x: shown.x, y: shown.y }, size, viewport);
    if (placement === undefined || placement.left !== next.left || placement.top !== next.top) setPlacement(next);
  });
  useEffect(() => {
    const holder = root.current;
    if (!isOpen || holder === null || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => remeasure((count) => count + 1));
    observer.observe(holder);
    return () => observer.disconnect();
  }, [isOpen]);
  useEffect(() => {
    if (shown === undefined || !placed || focusedFor.current === shown) return;
    focusedFor.current = shown;
    focusFirstRow();
  }, [shown, placed]);
  useEffect(() => {
    if (shown !== undefined && placed && focusedFor.current === shown && document.activeElement === document.body) focusFirstRow();
  }, [items]);
  useEffect(() => {
    const previous = lastSubmenuRow.current;
    lastSubmenuRow.current = activeSubmenu?.row;
    if (previous === undefined || previous === activeSubmenu?.row || !isOpen || document.activeElement !== document.body) return;
    const target = [activeSubmenu?.row, previous].find((row) => row?.isConnected === true);
    if (target === undefined) focusFirstRow();
    else target.focus();
  });
  useEffect(() => {
    if (!isOpen) return undefined;
    const closeWithoutRestoring = (): void => closeMenu(false);
    const insideMenu = (event: Event): boolean => event.target instanceof Node && root.current?.contains(event.target) === true;
    // A right-button press outside starts a new menu when it lands on the canvas, so the open menu is only closed once the press is released and nothing replaced it.
    let pressedOn: OpenMenu | undefined;
    const closeOnOutsidePress = (event: PointerEvent): void => {
      if (insideMenu(event)) return;
      if (event.button === 2) pressedOn = state.presentation.view.getState().openMenu;
      else closeMenu(false);
    };
    const closeAfterOutsideRightPress = (event: PointerEvent): void => {
      const pressed = pressedOn;
      pressedOn = undefined;
      if (pressed === undefined || event.button !== 2) return;
      setTimeout(() => {
        if (state.presentation.view.getState().openMenu === pressed) closeMenu(false);
      }, 0);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        const submenu = activeNow.current;
        if (submenu === undefined) closeMenu(true);
        else {
          setSubmenuOpen(undefined);
          submenu.row.focus();
        }
      } else if (event.key === 'Tab') {
        closeMenu(true);
      }
    };
    document.addEventListener('pointerdown', closeOnOutsidePress, true);
    document.addEventListener('pointerup', closeAfterOutsideRightPress, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', closeWithoutRestoring);
    window.addEventListener('blur', closeWithoutRestoring);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePress, true);
      document.removeEventListener('pointerup', closeAfterOutsideRightPress, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', closeWithoutRestoring);
      window.removeEventListener('blur', closeWithoutRestoring);
    };
  }, [isOpen, state]);

  if (shown === undefined) return null;
  const header = menuHeader(shown, graph, profile, targets?.length ?? 1);
  const hintOf = (id: string | undefined): string | undefined => (id === undefined ? undefined : bindings.find((candidate) => candidate.id === id)?.shown[0]);
  const contextNow = (): MenuContext => contextFor(shown);
  const listed = items.filter((item) => stateOf(item, contextNow()) !== 'hidden');
  const labelOf = (item: RegisteredMenuItem): string => (typeof item.label === 'function' ? item.label(contextNow()) : item.label);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    pointerDown.current = false;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.closest('.context-submenu') !== null) {
      const submenu = activeNow.current;
      if (event.key === 'ArrowLeft' && submenu !== undefined) {
        event.preventDefault();
        setSubmenuOpen(undefined);
        submenu.row.focus();
        return;
      }
      if (event.defaultPrevented) return;
      const inside = [...(target.closest('.context-submenu')?.querySelectorAll<HTMLElement>(SUBMENU_STOPS) ?? [])];
      const at = inside.indexOf(target);
      const to = at < 0 ? undefined : { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: inside.length - 1 }[event.key];
      if (to !== undefined && inside.length > 1) {
        event.preventDefault();
        inside[(to + inside.length) % inside.length]?.focus();
      }
      return;
    }
    if (event.key === 'ArrowRight' && target.getAttribute('aria-haspopup') === 'menu') {
      event.preventDefault();
      target.click();
      return;
    }
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(ROWS)];
    const next = { ArrowDown: rows.indexOf(target) + 1, ArrowUp: rows.indexOf(target) - 1, Home: 0, End: rows.length - 1 }[event.key];
    if (next === undefined || rows.length === 0) return;
    event.preventDefault();
    rows[(next + rows.length) % rows.length]?.focus();
  };

  return (
    <div
      className={`context-menu context-menu-${shown.kind}`}
      ref={root}
      style={placement === undefined ? { left: 0, top: 0, visibility: 'hidden' } : { left: placement.left, top: placement.top }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={onKeyDown}
    >
      <div
        className="menu-panel"
        role="menu"
        tabIndex={-1}
        aria-label={header === undefined ? CANVAS_MENU_NAME : undefined}
        aria-labelledby={header === undefined ? undefined : headingId}
        onScroll={() => setSubmenuOpen(undefined)}
      >
        {header === undefined ? null : (
          <div className="menu-header">
            <p className="menu-header-title" id={headingId}>
              {header.title}
            </p>
            {header.detail === undefined ? null : <p className="menu-header-detail">{header.detail}</p>}
          </div>
        )}
        {listed.map((item, at) => {
          const status = stateOf(item, contextNow());
          const inert = status !== 'enabled';
          const opensSubmenu = item.submenu !== undefined;
          return (
            <Fragment key={item.id}>
              {at > 0 && listed[at - 1]?.group !== item.group ? <div className="menu-separator" role="separator" /> : null}
              <button
                type="button"
                role="menuitem"
                className={`menu-row${status === 'enabled' ? '' : ` menu-row-${status}`}`}
                aria-disabled={inert ? true : undefined}
                aria-haspopup={opensSubmenu ? 'menu' : undefined}
                aria-expanded={opensSubmenu ? activeSubmenu?.item === item : undefined}
                tabIndex={-1}
                onPointerDown={() => {
                  pointerDown.current = true;
                }}
                onPointerEnter={(event) => setSubmenuOpen(opensSubmenu && !inert ? { menu: shown, id: item.id, registration: item.registration, row: event.currentTarget, takeFocus: false, ring: true } : undefined)}
                onClick={(event) => {
                  const byPointer = pointerDown.current;
                  pointerDown.current = false;
                  if (inert) return;
                  if (opensSubmenu) {
                    setSubmenuOpen({ menu: shown, id: item.id, registration: item.registration, row: event.currentTarget, takeFocus: true, ring: !byPointer });
                    return;
                  }
                  const context = contextNow();
                  if (targets === undefined) {
                    closeMenu(false);
                    item.run?.(context);
                    restoreFocus();
                    return;
                  }
                  // a row menu stays open over an answer, so it is asked before the menu is closed
                  const answer = item.run?.(context);
                  if (typeof answer === 'string') {
                    setFoot({ menu: shown, text: answer });
                    return;
                  }
                  closeMenu(false);
                  restoreFocus();
                }}
              >
                {item.icon}
                {item.kept === undefined ? (
                  <span className="menu-label">{labelOf(item)}</span>
                ) : (
                  <span className="menu-label menu-label-split">
                    <span className="menu-label-head">{labelOf(item).slice(0, -item.kept.length)}</span>
                    <span className="menu-label-kept">{item.kept}</span>
                  </span>
                )}
                {status === 'disabled' && item.disabledNote !== undefined ? <MenuNote note={item.disabledNote(contextNow())} /> : null}
                {opensSubmenu ? <span className="icon icon-chevron" aria-hidden="true" /> : null}
                {(hintOf(item.binding) ?? item.hint) === undefined || opensSubmenu ? null : (
                  <span className="menu-hint" aria-hidden="true">
                    {hintOf(item.binding) ?? item.hint}
                  </span>
                )}
              </button>
            </Fragment>
          );
        })}
        {foot?.menu !== shown ? null : (
          <>
            <div className="menu-separator" role="separator" />
            <p className="menu-foot" role="status">
              {foot.text}
            </p>
          </>
        )}
      </div>
      {targets === undefined || !placed ? null : <MenuNameTip key={`${shown.key} ${shown.x} ${shown.y}`} menu={root} keyboard={openedByKeyboard} />}
      {activeSubmenu === undefined ? null : (
        <Submenu item={activeSubmenu.item} row={activeSubmenu.row} takeFocus={activeSubmenu.takeFocus} ring={activeSubmenu.ring} context={contextNow()} close={() => setSubmenuOpen(undefined)} closeAll={() => closeMenu(true)} />
      )}
    </div>
  );
}
