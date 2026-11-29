import { useContext, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { useClientState, useSessionMask } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { replaceSelection } from '../canvas/apply-click.js';
import type { TableTab } from '../state/presentation-state.js';
import { allListed, drilledAnnouncement, goneBar, selectionChange, TABLE_COPY } from './copy.js';
import { relationshipsOf, type EntityRow, type RelationshipRow } from './row-model.js';
import type { ShowRow } from './row-openers.js';
import type { Announcer } from './selection-announcer.js';
import { relationshipName } from './selected-rows.js';
import { TableCommandsContext, type TableSteps } from './table-commands.js';
import { useShowSelected } from './use-show-selected.js';

interface Options {
  readonly ready: boolean;
  readonly tab: TableTab;
  /** Every shown entity and relationship, as the table words them. */
  readonly rows: readonly EntityRow[];
  readonly links: readonly RelationshipRow[];
  readonly drawer: RefObject<HTMLElement | null>;
  readonly scroller: RefObject<HTMLElement | null>;
  readonly showRow: RefObject<ShowRow | undefined>;
  readonly announcer: RefObject<Announcer | null>;
}

/** Where the focus goes once a step is drawn: a row, the first row, or the first row with the bar's Back where there is none. */
type Landing = { readonly row: string } | 'first' | 'drilled';

/**
 * The drill of the open drawer: which relationships the Relationships tab lists, the steps between the two tabs, and where each step leaves the focus.
 */
export function useTableDrill({ ready, tab, rows, links, drawer, scroller, showRow, announcer }: Options) {
  const state = useClientState();
  const mask = useSessionMask();
  const commands = useContext(TableCommandsContext);
  const drill = useStoreSelector(state.presentation.view, (current) => current.tableDrill);
  const menu = useStoreSelector(state.presentation.view, (current) => current.openMenu);
  const show = useShowSelected();
  const target = drill === undefined ? undefined : rows.find((row) => row.key === drill.entity);
  const narrowed = ready && drill !== undefined && !drill.gone && target !== undefined;
  const listed = narrowed ? relationshipsOf(links, drill.entity) : links;
  const gone = ready && drill?.gone === true ? drill : undefined;
  const goneName = gone === undefined ? '' : (gone.name?.mask === mask ? gone.name.text : TABLE_COPY.unnamedEntity);

  // read while the page still shows the narrowed list: the entity left it, and what had the focus may leave with it
  const held = useRef<{ readonly item: string | undefined; readonly onBar: boolean }>(undefined);
  if (ready && drill !== undefined && !drill.gone && target === undefined && held.current === undefined) {
    const active = document.activeElement;
    held.current = { item: active?.closest<HTMLElement>('[data-item]')?.dataset.item, onBar: active?.closest('.table-drill-bar') != null };
  }
  if (target !== undefined) held.current = undefined;

  const landing = useRef<Landing>(undefined);
  const land = (to: Landing): void => {
    const row = showRow.current?.(typeof to === 'string' ? '' : to.row);
    const fallback = to === 'drilled' ? drawer.current?.querySelector<HTMLElement>('.table-drill-back') : scroller.current;
    (row ?? fallback)?.focus();
  };
  useLayoutEffect(() => {
    const to = landing.current;
    if (to === undefined) return;
    landing.current = undefined;
    // showing a row draws it at once, which React refuses during a commit
    queueMicrotask(() => land(to));
  });

  useEffect(() => {
    if (gone === undefined) return;
    const before = held.current;
    held.current = undefined;
    if (before !== undefined && (before.onBar || (before.item !== undefined && !links.some((row) => row.key === before.item) && !rows.some((row) => row.key === before.item)))) queueMicrotask(() => land('first'));
    if (gone.told) return;
    announcer.current?.step(`${goneName}${goneBar(links.length).after}`);
    state.presentation.setTableDrill({ ...gone, told: true });
  });

  // a row menu does not outlive its row's place in the list
  useEffect(() => {
    if (menu?.kind !== 'table-entity' && menu?.kind !== 'table-relationship') return;
    const here: readonly { readonly key: string }[] = menu.kind === 'table-entity' ? (tab === 'entities' ? rows : []) : tab === 'relationships' ? listed : [];
    if (!ready || !here.some((row) => row.key === menu.key)) state.presentation.setOpenMenu(undefined);
  });
  useEffect(
    () => () => {
      if (state.presentation.view.getState().openMenu?.kind.startsWith('table-') === true) state.presentation.setOpenMenu(undefined);
    },
    [state],
  );

  const nameOf = (entity: string): string => rows.find((row) => row.key === entity)?.title.text ?? '';
  /** Selects the entity in the Entities tab and puts the focus on its row. */
  const toEntity = (entity: string, centre: boolean): void => {
    if (!rows.some((row) => row.key === entity)) return;
    announcer.current?.step(selectionChange(new Set(), new Set([entity]), nameOf), () => {
      replaceSelection(state, [entity]);
      state.presentation.setTableTab('entities');
    });
    landing.current = { row: entity };
    show(entity, centre);
  };
  const steps: TableSteps = {
    openEntity: (entity) => toEntity(entity, true),
    drill(entity) {
      const row = rows.find((candidate) => candidate.key === entity);
      if (row === undefined) return;
      const found = relationshipsOf(links, entity).length;
      announcer.current?.step(drilledAnnouncement(row.title.text, found, links.length), () => {
        replaceSelection(state, [entity]);
        state.presentation.setTableDrill({ entity, name: { text: row.title.text, mask }, gone: false, told: false });
        state.presentation.setTableTab('relationships');
      });
      landing.current = 'drilled';
      show(entity);
    },
    inspect(item) {
      // after the menu has given the focus back, so that the panel it opens keeps it
      queueMicrotask(() => {
        const row = [...(drawer.current?.querySelectorAll<HTMLElement>('[data-item]') ?? [])].find((candidate) => candidate.dataset.item === item);
        row?.querySelector<HTMLElement>('.table-inspect')?.click();
      });
    },
    relationship: (item) => links.find((row) => row.key === item),
    say: (sentence) => announcer.current?.step(sentence),
    name(item) {
      const link = links.find((row) => row.key === item);
      return link === undefined ? nameOf(item) : relationshipName(link);
    },
  };
  useLayoutEffect(() => {
    if (commands === undefined) return undefined;
    commands.current = steps;
    return () => {
      commands.current = undefined;
    };
  });

  return {
    listed,
    bar:
      narrowed && target !== undefined
        ? { name: target.title.text, back: () => toEntity(drill.entity, false), showAll: () => {
            announcer.current?.step(allListed(links.length), () => state.presentation.setTableDrill(undefined));
            landing.current = 'first';
          } }
        : undefined,
    gone:
      gone === undefined
        ? undefined
        : { name: goneName, dismiss: () => {
            state.presentation.setTableDrill(undefined);
            landing.current = 'first';
          } },
    /** The sentence in place of rows when the entity has no shown relationship. */
    noneOf: narrowed && listed.length === 0 ? target?.title.text : undefined,
  };
}
