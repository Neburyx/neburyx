import { useEffect, useId, useRef, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { AdminUsersResponse, DirectoryUser } from '@neburyx/contracts';
import { UiIcon } from '../shell/ui-icon.js';
import { IDENTITY_LINES, USERS_COPY, roleName, sensitiveLine } from './users-copy.js';

const FOCUSABLE = 'button:not(:disabled), [href], [tabindex]:not([tabindex="-1"])';

/** The access of one person, to read: nothing here changes anything. Focus stays inside until it closes. */
export function AccessDrawer({ user, mode, returnTo, onClose }: { readonly user: DirectoryUser; readonly mode: AdminUsersResponse['mode']; readonly returnTo: RefObject<HTMLButtonElement | null>; readonly onClose: () => void }) {
  const drawer = useRef<HTMLDivElement>(null);
  const headingId = useId();
  useEffect(() => {
    const page = document.getElementById('root');
    page?.setAttribute('inert', '');
    drawer.current?.querySelector<HTMLElement>('button')?.focus();
    return () => {
      page?.removeAttribute('inert');
      // the button that opened it takes focus back, when it is still there
      returnTo.current?.focus();
    };
  }, [returnTo]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...(drawer.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (first === undefined || last === undefined) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };
  return createPortal(
    <div className="access-drawer-scrim" onClick={(event) => (event.target === event.currentTarget ? onClose() : undefined)}>
      <div ref={drawer} className="access-drawer" role="dialog" aria-modal="true" aria-labelledby={headingId} tabIndex={-1} onKeyDown={onKeyDown}>
        <header>
          <h2 id={headingId}>{USERS_COPY.viewAccess}</h2>
          <button type="button" className="sheet-close" aria-label={USERS_COPY.close} onClick={onClose}>
            <UiIcon name="close" />
          </button>
        </header>
        <div className="access-drawer-body">
          <div className="access-drawer-person">
            <p className="access-drawer-name">{user.name}</p>
            <p>{user.email ?? USERS_COPY.noEmail}</p>
            <p>{IDENTITY_LINES[mode]}</p>
          </div>
          <dl className="access-drawer-role">
            <dt>{USERS_COPY.role}</dt>
            <dd>{roleName(user.role)}</dd>
          </dl>
          <h3>{USERS_COPY.assigned}</h3>
          {user.sources.length === 0 ? (
            <p>{USERS_COPY.noSources}</p>
          ) : (
            <ul>
              {user.sources.map((source) => (
                <li key={source.sourceId}>
                  <p className="access-drawer-source">{source.name}</p>
                  <p>
                    {USERS_COPY.sensitive}: {sensitiveLine(user.role, source)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
