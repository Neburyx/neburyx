import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ACCOUNT_COPY } from '../account/copy.js';
import { PasswordDialog } from '../account/password-dialog.js';
import { useApiClient } from '../api/client-context.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { leavePage } from '../session/leave-page.js';
import { sessionChannel } from '../session/session-channel.js';
import { signOutHere } from '../session/sign-out.js';
import { useClientState } from '../state/context.js';

const MENU_LABEL = 'Identity menu';
const SIGN_OUT = 'Sign out';
const SIGN_OUT_FAILED = ['Sign out did not work.', 'Try again.'] as const;
const GAP = 8;
/** How far Page Up and Page Down scroll the person's details, where a short window hides some: two lines. */
const PAGE = 32;

/** The right edge of the rail that holds the button, so the menu stands clear of the rail and not only of the button. */
function railEdge(button: HTMLButtonElement | null, rect: DOMRect): number {
  return button?.closest('.rail')?.getBoundingClientRect().right ?? rect.right;
}

/** Focuses the next or previous item, round the ends; from outside the items, the first or the last. */
function moveBy(panel: HTMLDivElement | null, step: 1 | -1): void {
  const items = [...(panel?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  const at = items.findIndex((item) => item === document.activeElement);
  const from = at === -1 && step === -1 ? 0 : at;
  items[(from + step + items.length) % items.length]?.focus();
}

/** `above` the block of the sidebar, or `beside` the initials of the navigation rail. */
type MenuSide = 'above' | 'beside';

export interface IdentityMenuProps {
  readonly principalId: string;
  /** Signing out goes on to the identity provider. */
  readonly atProvider: boolean;
  /** Where the person signs in again after signing out here; the address of the application's sign-in where it is left out. */
  readonly signInPath?: string;
  readonly side: MenuSide;
  readonly className: string;
  /** The button's name where its content is no name, as initials are. */
  readonly label?: string;
  /** Says who is signed in at the top of the menu, where the button does not. */
  readonly heading?: ReactNode;
  /** The person has a password here, so the menu offers to change it. */
  readonly localAccount?: boolean;
  readonly children: ReactNode;
}

export function IdentityMenu({ principalId, atProvider, signInPath, side, className, label, heading, localAccount = false, children }: IdentityMenuProps) {
  const client = useApiClient();
  const state = useClientState();
  const [place, setPlace] = useState<{ readonly left: number; readonly bottom: number } | undefined>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState(false);
  const sending = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  /** The first item, which takes the focus as the menu opens. */
  const item = useRef<HTMLButtonElement>(null);
  const person = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const headingId = useId();
  const open = place !== undefined;

  const close = (): void => {
    setPlace(undefined);
    setFailed(false);
  };
  const toggle = (): void => {
    const rect = button.current?.getBoundingClientRect();
    if (open || rect === undefined) return close();
    setPlace(side === 'above' ? { left: rect.left + GAP, bottom: window.innerHeight - rect.top + GAP } : { left: railEdge(button.current, rect) + GAP, bottom: window.innerHeight - rect.bottom });
  };

  useEffect(() => {
    if (!open) return undefined;
    item.current?.focus();
    // a press or the focus anywhere else puts the menu away, and leaves the focus where it went
    const dismiss = (event: Event): void => {
      if (event.target instanceof Node && (panel.current?.contains(event.target) === true || button.current?.contains(event.target) === true)) return;
      close();
    };
    // on the document: a press on the panel's text takes the focus off the item, and the keys must still be heard
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        moveBy(panel.current, event.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (person.current !== null && (event.key === 'PageUp' || event.key === 'PageDown')) {
        event.preventDefault();
        person.current.scrollTop += event.key === 'PageDown' ? PAGE : -PAGE;
        return;
      }
      if (event.key !== 'Escape' && event.key !== 'Tab') return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
      }
      close();
      button.current?.focus();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const openAccount = (): void => {
    close();
    // the dialog gives the focus back to what had it as it opened
    button.current?.focus();
    setChanging(true);
  };
  const described = heading === undefined ? undefined : headingId;

  const signOut = async (): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailed(false);
    const draft = draftSyncOf(state, client);
    const result = await signOutHere({ client, draft, principalId, atProvider, ...(signInPath === undefined ? {} : { signInPath }), channel: sessionChannel(), leave: (to) => leavePage(to, draft) });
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
        <div ref={panel} className={`menu-panel identity-menu identity-menu-${side}`} style={{ left: place.left, bottom: place.bottom }}>
          {heading === undefined ? null : (
            <div ref={person} id={headingId} className="identity-menu-person">
              {heading}
            </div>
          )}
          {failed ? (
            <p role="alert" className="identity-menu-failure">
              <span>{SIGN_OUT_FAILED[0]}</span> <span>{SIGN_OUT_FAILED[1]}</span>
            </p>
          ) : null}
          <div id={menuId} role="menu" aria-label={MENU_LABEL}>
            {localAccount ? (
              <button ref={item} type="button" role="menuitem" className="menu-row" aria-haspopup="dialog" aria-describedby={described} onClick={openAccount}>
                <span className="menu-label">{ACCOUNT_COPY.account}</span>
              </button>
            ) : null}
            <button ref={localAccount ? undefined : item} type="button" role="menuitem" className="menu-row" aria-disabled={busy || undefined} aria-describedby={localAccount ? undefined : described} onClick={() => void signOut()}>
              <span className="menu-label">{SIGN_OUT}</span>
            </button>
          </div>
        </div>
      ) : null}
      {changing ? <PasswordDialog principalId={principalId} onClose={() => setChanging(false)} /> : null}
    </>
  );
}
