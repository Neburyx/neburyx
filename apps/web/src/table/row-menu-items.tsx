import { isEdgeKey } from '../state/keys.js';
import type { OpenMenu } from '../state/presentation-state.js';
import { MENU_GROUP, MENU_ORDER, type RegisteredMenuItem } from '../workspace/menu-registry.js';
import type { SelectionAction } from '../workspace/selection-actions.js';

/** The table's two copying items: one row's menu has the first, a menu about several items the second. */
export const COPY_ONE = 'copy-id';
export const COPY_SEVERAL = 'copy-ids';

/** The actions of the selection bar a row menu leaves to the bar. */
const BAR_ONLY: readonly string[] = ['group'];

/** The key that Enter on a relationship row already has, so no other item of the table's menus claims it. */
const ENTER_HINT = '↵';

export interface RowMenuSources {
  /** The table's own items of the menu's kind. */
  readonly own: readonly RegisteredMenuItem[];
  /** The actions of the selection bar. */
  readonly actions: readonly SelectionAction[];
  /** The items of the canvas's relationship menu. */
  readonly relationship: readonly RegisteredMenuItem[];
}

/** What a row menu is about: the selected items the canvas draws, when the pressed row is one of several of them, and otherwise the pressed row alone. */
export function rowMenuTargets(open: OpenMenu, drawnSelection: readonly string[]): readonly string[] {
  if (open.key === undefined) return [];
  return drawnSelection.length > 1 && drawnSelection.includes(open.key) ? drawnSelection : [open.key];
}

/** The parts of a menu, each divided from the next. */
function parts(kind: OpenMenu['kind'], sections: readonly (readonly RegisteredMenuItem[])[]): readonly RegisteredMenuItem[] {
  return sections.filter((section) => section.length > 0).flatMap((section, at) => section.map((item, place) => ({ ...item, kind, group: at, order: place })));
}

/** A selection action as a menu item: the same label, command and state as on the bar. */
function asItem(action: SelectionAction, targets: readonly string[], kind: OpenMenu['kind']): RegisteredMenuItem {
  // the key of an action that acts on one entity is shown only where it would act
  const oneEntity = targets.length === 1 && targets.every((key) => !isEdgeKey(key));
  const binding = action.binding === undefined || (action.bindingNeedsOne === true && !oneEntity) ? undefined : action.binding;
  const { label, state } = action;
  return {
    id: action.id,
    kind,
    registration: 0,
    icon: null,
    group: 0,
    order: 0,
    label: (context) => (typeof label === 'function' ? label(targets, context.state) : label),
    ...(binding === undefined ? {} : { binding }),
    ...(state === undefined ? {} : { state: (context) => state(targets, context.state) }),
    run: () => action.run(targets),
  };
}

/**
 * The items of a row menu. Several selected items get Inspect of the pressed row and the actions of the selection bar. One entity row gets the table's way in, Inspect and the same actions on that entity. One relationship row gets the ways to
 * its ends, Inspect and the canvas's relationship items, which are the same registrations the canvas menu reads.
 */
export function rowMenuItems(open: OpenMenu, targets: readonly string[], { own, actions, relationship }: RowMenuSources): readonly RegisteredMenuItem[] {
  const several = targets.length > 1;
  const inspect = own.filter((item) => item.id === 'inspect');
  const copy = own.filter((item) => item.id === (several ? COPY_SEVERAL : COPY_ONE));
  const ways = own.filter((item) => ![inspect[0]?.id, COPY_ONE, COPY_SEVERAL].includes(item.id));
  const shared = actions.filter((action) => !BAR_ONLY.includes(action.id)).map((action) => asItem(action, targets, open.kind));
  if (several) return parts(open.kind, [inspect, shared, copy]);
  if (open.kind === 'table-entity') return parts(open.kind, [ways, inspect, shared, copy]);
  const canvas = relationship.filter((item) => item.devOnly !== true).map((item): RegisteredMenuItem => {
    // Enter on a row is Inspect, so the canvas's own Enter is not claimed here
    if (item.hint !== ENTER_HINT) return item;
    const { hint: _, ...rest } = item;
    return rest;
  });
  // Copy ID stands with the canvas's copying items, before the way to the source record
  const all = [...canvas, ...copy.map((item) => ({ ...item, group: MENU_GROUP.relationship.copy, order: MENU_ORDER.relationship.openSourceRecord - 1 }))].sort((a, b) => a.group - b.group || a.order - b.order);
  const groups = [...new Set(all.map((item) => item.group))];
  return parts(open.kind, [ways, inspect, ...groups.map((group) => all.filter((item) => item.group === group))]);
}
