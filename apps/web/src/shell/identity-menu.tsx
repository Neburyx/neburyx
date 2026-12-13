import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useApiClient } from '../api/client-context.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { leavePage } from '../session/leave-page.js';
import { sessionChannel } from '../session/session-channel.js';
import { signOutHere } from '../session/sign-out.js';
import { useClientState } from '../state/context.js';

const MENU_LABEL = 'Identity menu';
const SIGN_OUT = 'Sign out';
const SIGN_OUT_FAILED = 'Sign out did not work. Try again.';
const GAP = 8;

/** `above` the block of the sidebar, or `beside` the initials of the navigation rail. */
type MenuSide = 'above' | 'beside';

export interface IdentityMenuProps {
  readonly principalId: string;
  readonly side: MenuSide;
  readonly className: string;
  /** The button's name where its content is no name, as initials are. */
  readonly label?: string;
  readonly children: ReactNode;
}

export function IdentityMenu({ principalId, side, className, label, children }: IdentityMenuProps) {
  const client = useApiClient();
  const state = useClientState();
  const [place, setPlace] = useState<{ readonly left: number; readonly bottom: number } | undefined>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const item = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const open = place !== undefined;

  const close = (): void => {
    setPlace(undefined);
    setFailed(false);
  };
  const toggle = (): void => {
    const rect = button.current?.getBoundingClientRect();
    if (open || rect === undefined) return close();
    setPlace(side === 'above' ? { left: rect.left + GAP, bottom: window.innerHeight - rect.top + GAP } : { left: rect.right + GAP, bottom: window.innerHeight - rect.bottom });
  };

  useEffect(() => {
    if (!open) return undefined;
    item.current?.focus();
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && (panel.current?.contains(event.target) === true || button.current?.contains(event.target) === true)) return;
      close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Escape' && event.key !== 'Tab') return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
    }
    close();
    button.current?.focus();
  };

  const signOut = async (): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailed(false);
    const draft = draftSyncOf(state, client);
    const result = await signOutHere({ client, draft, principalId, channel: sessionChannel(), leave: (to) => leavePage(to, draft) });
    if (result === 'left') return;
    sending.current = false;
    setBusy(false);
    if (result === 'failed') setFailed(true);
    else {
      // what could not be saved is said where the investigation says it
      close();
      button.current?.focus();
    }
  };

  return (
    <>
      <button ref={button} type="button" className={className} aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={toggle}>
        {children}
      </button>
      {open ? (
        <div ref={panel} className="menu-panel identity-menu" onKeyDown={onKeyDown} style={{ left: place.left, bottom: place.bottom }}>
          {failed ? (
            <p role="alert" className="identity-menu-failure">
              {SIGN_OUT_FAILED}
            </p>
          ) : null}
          <div id={menuId} role="menu" aria-label={MENU_LABEL}>
            <button ref={item} type="button" role="menuitem" className="menu-row" aria-disabled={busy || undefined} onClick={() => void signOut()}>
              <span className="menu-label">{SIGN_OUT}</span>
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
