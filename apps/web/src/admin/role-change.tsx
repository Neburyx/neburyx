import type { AdminRoleRequest, DirectoryUser } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { answeredData, useShellData } from '../shell/shell-data.js';
import { AccountDialog, type AccountNotice } from './account-dialog.js';
import { LeftInvites } from './left-invites.js';
import { ROLE_COPY } from './role-copy.js';
import { ROLES, roleName } from './users-copy.js';

export type Role = AdminRoleRequest['role'];

export function RoleSelect({ user, refused, waiting, onPick }: { readonly user: DirectoryUser; readonly refused: boolean; readonly waiting: boolean; readonly onPick: (role: Role, control: HTMLSelectElement) => void }) {
  return (
    <select
      className="select-control admin-user-role"
      aria-label={ROLE_COPY.control(user.name)}
      aria-invalid={refused ? true : undefined}
      // not disabled, which would drop the focus just given back to it: a pick is not taken instead
      aria-disabled={waiting ? true : undefined}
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
  readonly onSettled: (notice: AccountNotice) => void;
}

/** Asks before a role is changed, and sends it. */
export function RoleDialog({ user, role, onClose, onSettled }: Props) {
  const client = useApiClient();
  const { me } = useShellData();
  const self = answeredData(me)?.principal.id === user.id;
  return (
    <AccountDialog
      user={user}
      title={ROLE_COPY.title(user.name)}
      confirmLabel={ROLE_COPY.confirm}
      busyLabel={ROLE_COPY.busy}
      tone="primary"
      send={(signal) => client.putAdminUserRole(user.id, { role, expectedVersion: user.version }, signal)}
      saved={ROLE_COPY.saved(user.name, roleName(role))}
      unknown={ROLE_COPY.unknown(user.name)}
      onClose={onClose}
      onSettled={onSettled}
    >
      <p>{self ? ROLE_COPY.own(roleName(user.role), roleName(role)) : ROLE_COPY.change(user.name, roleName(user.role), roleName(role))}</p>
      {user.role === 'administrator' && role !== 'administrator' ? <LeftInvites userId={user.id} own={self} always /> : null}
    </AccountDialog>
  );
}
