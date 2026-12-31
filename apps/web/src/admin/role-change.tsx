import { useState } from 'react';
import type { AdminRoleRequest, DirectoryUser } from '@neburyx/contracts';
import type { ApiFailure } from '../api/client.js';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { UNEXPECTED } from '../api/use-request.js';
import { ConfirmDialog } from '../lifecycle/confirm-dialog.js';
import { messageOf } from '../lifecycle/status-flow.js';
import { answeredData, useShellData } from '../shell/shell-data.js';
import { ROLE_COPY } from './role-copy.js';
import { ROLES, roleName } from './users-copy.js';

export type Role = AdminRoleRequest['role'];

/** What a change came to, as the page says it once the dialog is gone. */
export type RoleNotice =
  | { readonly kind: 'saved' | 'gone' | 'unknown'; readonly text: string }
  | { readonly kind: 'elsewhere' }
  | { readonly kind: 'last-administrator'; readonly userId: string; readonly text: string };

/** The answers that say for certain that nothing was stored: the dialog stays and offers the same change again. */
const NOT_STORED: ReadonlySet<ApiFailure['code']> = new Set<ApiFailure['code']>(['AUDIT_UNAVAILABLE', 'RATE_LIMITED', 'INVALID_REQUEST']);

export function RoleSelect({ user, refused, onPick }: { readonly user: DirectoryUser; readonly refused: boolean; readonly onPick: (role: Role, control: HTMLSelectElement) => void }) {
  return (
    <select
      className="select-control admin-user-role"
      aria-label={ROLE_COPY.control(user.name)}
      aria-invalid={refused ? true : undefined}
      // a role is not changed for a disabled account
      disabled={user.status === 'disabled'}
      value={user.role ?? ''}
      onChange={(event) => onPick(event.target.value as Role, event.target)}
      onKeyDown={(event) => {
        // some browsers take each arrow press as a pick on a closed list, so the list is opened instead
        if (event.altKey || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || typeof event.currentTarget.showPicker !== 'function') return;
        event.preventDefault();
        event.currentTarget.showPicker();
      }}
    >
      {user.role === null ? <option value="" disabled>{roleName(null)}</option> : null}
      {Object.entries(ROLES).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </select>
  );
}

interface Props {
  readonly user: DirectoryUser;
  readonly role: Role;
  readonly onClose: () => void;
  readonly onSettled: (notice: RoleNotice) => void;
}

/** Asks before a role is changed, and sends it. */
export function RoleDialog({ user, role, onClose, onSettled }: Props) {
  const client = useApiClient();
  const { me, reloadMe, refuseAdminRead } = useShellData();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const self = answeredData(me)?.principal.id === user.id;
  const save = async () => {
    setBusy(true);
    setProblem(undefined);
    const result = await boundedRead((own) => client.putAdminUserRole(user.id, { role, expectedVersion: user.version }, own)).catch(() => UNEXPECTED);
    setBusy(false);
    // of the caller's own role too: their sessions have ended, so the list read that follows is refused and signs the page out
    if (result.ok) return onSettled({ kind: 'saved', text: ROLE_COPY.saved(user.name, roleName(role)) });
    const { failure } = result;
    if (failure.code === 'ACCESS_DENIED' || failure.code === 'UNAUTHENTICATED') {
      refuseAdminRead?.(failure);
      return;
    }
    if (failure.code === 'CONFLICT') {
      const reason = 'details' in failure ? failure.details?.reason : undefined;
      if (reason === 'read-access-changed') {
        onClose();
        reloadMe();
        return;
      }
      return onSettled(reason === 'last-administrator' ? { kind: 'last-administrator', userId: user.id, text: ROLE_COPY.lastAdministrator(user.name) } : { kind: 'elsewhere' });
    }
    if (failure.code === 'NOT_FOUND') return onSettled({ kind: 'gone', text: ROLE_COPY.gone(user.name) });
    if (NOT_STORED.has(failure.code)) return setProblem(messageOf(failure));
    onSettled({ kind: 'unknown', text: ROLE_COPY.unknown(user.name) });
  };
  return (
    <ConfirmDialog
      title={ROLE_COPY.title(user.name)}
      confirmLabel={problem === undefined ? ROLE_COPY.confirm : ROLE_COPY.retry}
      busyLabel={ROLE_COPY.busy}
      busy={busy}
      canConfirm
      initialFocus="cancel"
      lockWhileBusy
      onConfirm={() => void save()}
      onClose={onClose}
      {...(problem === undefined ? {} : { message: problem })}
    >
      <p>{self ? ROLE_COPY.own(roleName(user.role), roleName(role)) : ROLE_COPY.change(user.name, roleName(user.role), roleName(role))}</p>
      <p className="admin-dialog-recorded">{ROLE_COPY.recorded}</p>
    </ConfirmDialog>
  );
}
