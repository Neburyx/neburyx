import { useRef } from 'react';
import type { DirectoryUser } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { ActionMenu } from '../lifecycle/action-menu.js';
import { answeredData, useShellData } from '../shell/shell-data.js';
import { AccountDialog, type AccountNotice } from './account-dialog.js';
import { RECOVERY_COPY } from './recovery-copy.js';
import type { RecoveryPurpose } from './recovery-link.js';
import { LeftInvites } from './left-invites.js';
import { STATUS_COPY } from './status-copy.js';

type StatusVerb = 'disable' | 'enable';
export type AccountVerb = StatusVerb | RecoveryPurpose | 'transfer';

export function AccountMenu({ user, waiting, onPick }: { readonly user: DirectoryUser; readonly waiting: boolean; readonly onPick: (verb: AccountVerb, button: HTMLButtonElement) => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const { me } = useShellData();
  const self = answeredData(me)?.principal.id === user.id;
  const label = STATUS_COPY.menu(user.name);
  const item = (verb: AccountVerb, text: string, separated = false) => ({
    id: verb,
    label: text,
    separated,
    // not disabled: the menu puts the focus, and so Esc and the arrows, only on an item that is not
    disabled: false,
    ...(waiting ? { description: STATUS_COPY.waiting } : {}),
    run: (close: (restoreFocus: boolean) => void) => {
      // the button takes the focus before the dialog opens, so that it is there to get it back
      close(true);
      if (!waiting && button.current !== null) onPick(verb, button.current);
    },
  });
  // nobody recovers their own account here: their sessions would end before the link could be shown
  const recovery = user.status === 'disabled' || self ? [] : [item('password_reset', RECOVERY_COPY.password_reset.item), item('mfa_reset', RECOVERY_COPY.mfa_reset.item)];
  const verb = user.status === 'disabled' ? 'enable' : 'disable';
  return <ActionMenu buttonRef={button} buttonLabel={label} menuLabel={label} align="end" items={[...recovery, item(verb, STATUS_COPY[verb].item, recovery.length > 0), ...(user.status === 'disabled' ? [item('transfer', STATUS_COPY.transfer.item)] : [])]} />;
}

interface Props {
  readonly user: DirectoryUser;
  readonly verb: StatusVerb;
  readonly onClose: () => void;
  readonly onSettled: (notice: AccountNotice) => void;
}

/** Asks before an account is disabled or enabled, and sends it. */
export function StatusDialog({ user, verb, onClose, onSettled }: Props) {
  const client = useApiClient();
  const { me } = useShellData();
  const self = answeredData(me)?.principal.id === user.id;
  const copy = STATUS_COPY[verb];
  const body = { expectedVersion: user.version };
  return (
    <AccountDialog
      user={user}
      title={copy.title(user.name)}
      confirmLabel={copy.confirm}
      busyLabel={copy.busy}
      {...(verb === 'enable' ? { tone: 'primary' as const } : {})}
      send={(signal) => (verb === 'disable' ? client.postAdminUserDisable(user.id, body, signal) : client.postAdminUserEnable(user.id, body, signal))}
      saved={copy.saved(user.name)}
      unknown={copy.unknown(user.name)}
      onClose={onClose}
      onSettled={onSettled}
    >
      {(verb === 'disable' && self ? STATUS_COPY.disable.own : copy.lines).map((line) => <p key={line}>{line}</p>)}
      {verb === 'disable' ? <LeftInvites userId={user.id} own={self} always={user.role === 'administrator'} /> : null}
    </AccountDialog>
  );
}
