import type { NamedView } from '@neburyx/contracts';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Coverable, useCover } from '../access/cover.js';
import { useApiClient } from '../api/client-context.js';
import { BANNER_REGION_CLASS } from '../banner/status-banner.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { DELETE_VIEW, VIEWS_CONTROL, VIEWS_TITLE, VIEW_ALREADY_DELETED, VIEW_DELETED, RENAME_CONFLICT, deleteViewTitle } from './copy.js';
import { DeleteViewDialog } from './delete-view-dialog.js';
import { RestoreConfirm } from './restore-confirm.js';
import { viewListOf } from './view-list.js';
import { ViewsPanel } from './views-panel.js';
import { IconLabel } from '../shell/ui-icon.js';
import { useViewOnlyWhenProvided } from '../shell/shell-data.js';
import { OversightLocked, useOversightShown } from '../workspace/oversight-lock.js';

/** The space kept between the banner above the canvas and the panel, in pixels. */
const BANNER_GAP_PX = 8;

/** Where the panel starts when a banner is showing: below it, so the banner's own actions stay in reach. A region counts by the box it draws, since its hidden announcement text can stay after a banner goes. */
function clearanceBelowBanner(): number | undefined {
  const bottoms = [...document.querySelectorAll<HTMLElement>(`.${BANNER_REGION_CLASS}`)].map((region) => region.getBoundingClientRect()).filter((box) => box.height > 0).map((box) => box.bottom);
  const lowest = Math.max(0, ...bottoms);
  return lowest > 0 ? Math.ceil(lowest) + BANNER_GAP_PX : undefined;
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The Views control of the header: it opens the Views panel under it, reads the list as it opens, and gives the focus back to itself when the panel closes. */
export function ViewsControl() {
  const state = useClientState();
  const client = useApiClient();
  const investigationId = useStoreSelector(state.investigation, (current) => current.id);
  const shown = useStoreSelector(state.investigation, (current) => current.record !== null);
  const readOnly = useStoreSelector(state.investigation, (current) => current.record?.readOnly === true);
  const sourceBound = useStoreSelector(state.investigation, (current) => current.sourceId !== null);
  const viewOnly = useViewOnlyWhenProvided();
  const oversight = useOversightShown();
  const [open, setOpen] = useState(false);
  const [top, setTop] = useState<number | undefined>(undefined);
  const [restoring, setRestoring] = useState<NamedView | undefined>(undefined);
  const [deleting, setDeleting] = useState<NamedView | undefined>(undefined);
  const [message, setMessage] = useState<string | undefined>(undefined);
  const [focusAfter, setFocusAfter] = useState<string | undefined>(undefined);
  const trigger = useRef<HTMLElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const list = viewListOf(state, client);
  const cover = useCover();
  const readUnder = useStoreSelector(state.investigation, (current) => current.access);
  const listed = useStoreSelector(list.state, (current) => current);
  const openNow = useRef(open);
  openNow.current = open;
  const asked = listed.kind === 'ready' ? listed.items.find((item) => item.id === deleting?.id) : undefined;

  // names answered under other access are asked for anew, before any is drawn again
  useLayoutEffect(() => {
    if (openNow.current) void list.load();
  }, [readUnder, list]);

  // a view the list no longer holds cannot be asked about
  useEffect(() => {
    if (listed.kind === 'ready' && asked === undefined) setDeleting(undefined);
  }, [listed, asked]);

  useEffect(() => {
    if (!open) return undefined;
    void list.load();
    const onPress = (event: PointerEvent): void => {
      // a dialog opened from the panel is outside it, and a press in the dialog must not close the panel under it
      if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return;
      const target = event.target;
      if (target instanceof Node && (panel.current?.contains(target) === true || button.current?.contains(target) === true)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onPress);
    return () => document.removeEventListener('pointerdown', onPress);
  }, [open, list]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    setTop(clearanceBelowBanner());
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => setTop(clearanceBelowBanner()));
    for (const region of document.querySelectorAll(`.${BANNER_REGION_CLASS}`)) observer.observe(region);
    return () => observer.disconnect();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    (panel.current?.querySelector<HTMLElement>(FOCUSABLE) ?? panel.current)?.focus();
  }, [open]);

  useEffect(() => {
    setOpen(false);
    setRestoring(undefined);
    setDeleting(undefined);
    setMessage(undefined);
  }, [investigationId]);

  if (oversight) {
    return (
      <div className="views-control">
        <OversightLocked className="header-link">
          <IconLabel icon="triangle-down">{VIEWS_CONTROL}</IconLabel>
        </OversightLocked>
      </div>
    );
  }
  if (!shown) {
    return viewOnly && sourceBound ? (
      <div className="views-control">
        <button type="button" className="header-link" disabled>
          <IconLabel icon="triangle-down">{VIEWS_CONTROL}</IconLabel>
        </button>
      </div>
    ) : null;
  }
  const close = (): void => {
    setOpen(false);
    setRestoring(undefined);
    setDeleting(undefined);
    setMessage(undefined);
    button.current?.focus();
  };
  // the view that takes the focus once the row is gone: the next one, else the one before it, else the note of the empty panel
  const neighbourOf = (view: NamedView): string => {
    const shown = list.state.getState();
    const items = shown.kind === 'ready' ? shown.items : [];
    const at = items.findIndex((candidate) => candidate.id === view.id);
    return (items[at + 1] ?? items[at - 1])?.id ?? 'empty';
  };
  // React's CSSProperties type has no custom properties, so the cast
  const panelStyle = top === undefined ? undefined : ({ '--views-panel-top': `${top}px` } as CSSProperties);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    close();
  };
  return (
    <div className="views-control">
      <button type="button" ref={button} className="header-link" aria-haspopup="dialog" aria-expanded={open} disabled={viewOnly} onClick={() => (open ? close() : setOpen(true))}>
        <IconLabel icon="triangle-down">{VIEWS_CONTROL}</IconLabel>
      </button>
      {open && !viewOnly ? (
        <div className="views-panel" role="dialog" aria-labelledby={titleId} tabIndex={-1} ref={panel} style={panelStyle} onKeyDown={onKeyDown}>
          {cover === undefined ? null : (
            <h2 id={titleId} className="views-title">
              {VIEWS_TITLE}
            </h2>
          )}
          {/* a view's name may be the title made for the investigation, so the panel is covered with it */}
          <Coverable>
            <ViewsPanel list={list} titleId={titleId} onRestore={setRestoring} onDelete={(view, from) => {
              trigger.current = from;
              setMessage(undefined);
              setDeleting(view);
            }} message={message} focusAfter={focusAfter} onFocused={() => setFocusAfter(undefined)} readOnly={readOnly} />
          </Coverable>
        </div>
      ) : null}
      {restoring === undefined ? null : <RestoreConfirm view={restoring} onClose={close} />}
      {deleting === undefined ? null : (
        <DeleteViewDialog
          title={cover !== undefined || asked === undefined ? DELETE_VIEW : deleteViewTitle(asked.name)}
          send={async (note) => {
            const target = neighbourOf(deleting);
            const outcome = await list.remove(deleting.id, note);
            if (outcome.kind === 'deleted') setFocusAfter(target);
            return outcome;
          }}
          onDeleted={() => setMessage(VIEW_DELETED)}
          onChangedElsewhere={() => setMessage(RENAME_CONFLICT)}
          onGone={() => setMessage(VIEW_ALREADY_DELETED)}
          onClose={() => {
            setDeleting(undefined);
            if (trigger.current?.isConnected === true) trigger.current.focus();
          }}
        />
      )}
    </div>
  );
}
