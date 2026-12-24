import { useEffect, useId, useRef, useState } from 'react';
import type { ApiClient } from '../api/client.js';
import { useBanner } from '../banner/banner-context.js';
import { exportBlockedOf } from '../state/investigation-state.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { useViewOnlyWhenProvided } from '../shell/shell-data.js';
import { OversightLocked, useOversightShown } from '../workspace/oversight-lock.js';
import { DONE_ANNOUNCEMENT, EXPORT_BUTTON, EXPORT_DISABLED_SOURCE, EXPORT_ROLE_LOCKED, EXPORT_VIEWERS_LOCKED } from './copy.js';
import { ExportDialog } from './export-dialog.js';
import { showDownloadRefused, showDownloadSourceChanged } from './refused-banner.js';

/** The Export button of the header: it stays available for a closed or an archived investigation, since an export changes nothing, and is dimmed with its reason when the source changed, since an export reads the source. For a person who may not export it can be focused and says so in its tooltip. */
export function ExportButton({ client }: { readonly client: ApiClient }) {
  const state = useClientState();
  const banner = useBanner();
  const investigationId = useStoreSelector(state.investigation, (held) => held.id);
  const blocked = useStoreSelector(state.investigation, (held) => exportBlockedOf(held.record));
  const reasonId = useId();
  const tipId = useId();
  const viewOnly = useViewOnlyWhenProvided();
  const oversight = useOversightShown();
  // a changed source is the cause an operator must act on, so it is shown before the role
  const locked = viewOnly && !blocked;
  const [tipDismissed, setTipDismissed] = useState(false);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // a dialog open when the source changes is closed, not hidden: it must not come back by itself, and the focus goes to the page heading since the dimmed button cannot take it
  useEffect(() => {
    if (!blocked || !open) return;
    setOpen(false);
    const heading = document.querySelector<HTMLElement>('h1');
    if (heading === null) return;
    heading.tabIndex = -1;
    heading.focus();
  }, [blocked, open]);
  const close = (): void => {
    setOpen(false);
    queueMicrotask(() => button.current?.focus());
  };
  if (oversight) return <OversightLocked className="header-link">{EXPORT_BUTTON}</OversightLocked>;
  return (
    <>
      <span className={locked ? 'export-locked' : 'export-offered'} data-dismissed={tipDismissed ? '' : undefined} onPointerLeave={() => setTipDismissed(false)}>
        <button
          ref={button}
          type="button"
          className="header-link"
          disabled={!locked && (investigationId === null || blocked)}
          aria-disabled={locked ? true : undefined}
          title={blocked ? EXPORT_DISABLED_SOURCE : undefined}
          aria-describedby={blocked ? reasonId : locked ? tipId : undefined}
          aria-haspopup={locked ? undefined : 'dialog'}
          onBlur={() => setTipDismissed(false)}
          onKeyDown={(event) => {
            if (locked && event.key === 'Escape') setTipDismissed(true);
          }}
          onClick={() => {
            if (locked) return;
            setDone(false);
            setOpen(true);
          }}
        >
          {EXPORT_BUTTON}
        </button>
        {locked ? (
          <span id={tipId} role="tooltip" className="export-locked-tip">
            <strong>{EXPORT_ROLE_LOCKED}</strong> <span>{EXPORT_VIEWERS_LOCKED}</span>
          </span>
        ) : null}
      </span>
      {blocked ? (
        <span id={reasonId} className="visually-hidden">
          {EXPORT_DISABLED_SOURCE}
        </span>
      ) : null}
      <span role="status" className="visually-hidden">
        {done ? DONE_ANNOUNCEMENT : ''}
      </span>
      {open && !blocked && !viewOnly ? <ExportDialog client={client} onClose={close} onDone={() => setDone(true)} onAccessChanged={() => showDownloadRefused(banner, () => setOpen(true))} onSourceChanged={() => showDownloadSourceChanged(banner)} /> : null}
    </>
  );
}
