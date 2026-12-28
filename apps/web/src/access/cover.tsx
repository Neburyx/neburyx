import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { HeldUnavailable } from './held-notice.js';

/** Set while what the shown source drew is covered. */
export interface Cover {
  /** Reads the person's record again. */
  readonly retry: () => void;
}

const CoverContext = createContext<Cover | undefined>(undefined);

export const CoverProvider = CoverContext.Provider;

export const useCover = (): Cover | undefined => useContext(CoverContext);

const boxed = (): HTMLDivElement => {
  const box = document.createElement('div');
  box.style.display = 'contents';
  return box;
};

/** Keeps its children mounted, with what was typed into them, and takes them out of the document while `out`. Focus that was on one of them returns with them, unless the person has put it elsewhere. */
export function KeptOut({ out, children }: { readonly out: boolean; readonly children: ReactNode }) {
  const [box] = useState(boxed);
  const focused = useRef<HTMLElement | undefined>(undefined);
  const place = useCallback(
    (host: HTMLDivElement | null) => {
      if (host === null) return;
      if (out) {
        const active = box.ownerDocument.activeElement;
        if (active instanceof HTMLElement && box.contains(active)) focused.current = active;
        box.remove();
      } else if (box.parentNode !== host) {
        host.append(box);
        // nowhere, or on something around this place, such as the dialog the unavailable state stood in
        if (box.ownerDocument.activeElement?.contains(host) !== false) focused.current?.focus();
        focused.current = undefined;
      }
    },
    [box, out],
  );
  return (
    <>
      <div ref={place} style={{ display: 'contents' }} />
      {createPortal(children, box)}
    </>
  );
}

/** What a dialog draws of the source: while covered, the unavailable state stands in its place and what was typed is kept. */
export function Coverable({ children }: { readonly children: ReactNode }) {
  const cover = useCover();
  return (
    <>
      {cover === undefined ? null : <HeldUnavailable onRetry={cover.retry} />}
      <KeptOut out={cover !== undefined}>{children}</KeptOut>
    </>
  );
}
