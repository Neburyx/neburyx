import { useState } from 'react';
import type { AdminRecoveryLink, DirectoryUser } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { Dialog } from '../views/dialog.js';
import { AccountDialog, type AccountNotice } from './account-dialog.js';
import { LinkOnce, moment } from './invite-user.js';
import { RECOVERY_COPY } from './recovery-copy.js';

export type RecoveryPurpose = 'password_reset';

const ASKS = { password_reset: { copy: RECOVERY_COPY.password, post: 'postAdminUserResetPassword' } } as const;

interface Props {
  readonly user: DirectoryUser;
  readonly purpose: RecoveryPurpose;
  readonly onClose: () => void;
  readonly onSettled: (notice: AccountNotice) => void;
  /** The link has been shown and the dialog is done with. */
  readonly onDone: () => void;
}

/** Asks before a recovery link is issued, then shows it: the answer is held here alone, so closing the dialog is the end of the link. */
export function RecoveryDialog({ user, purpose, onClose, onSettled, onDone }: Props) {
  const client = useApiClient();
  const [made, setMade] = useState<AdminRecoveryLink>();
  const { copy, post } = ASKS[purpose];
  if (made !== undefined) {
    return (
      <Dialog title={copy.made} onClose={onDone} closeOnEscape={false} initialFocus="input" className="invite-dialog">
        {() => <LinkOnce name={user.name} value={made.link} warning={copy.warning(moment(made.expiresAt))} recorded={RECOVERY_COPY.recorded} done={RECOVERY_COPY.done} onDone={onDone} />}
      </Dialog>
    );
  }
  return (
    <AccountDialog<AdminRecoveryLink>
      user={user}
      title={copy.title}
      confirmLabel={RECOVERY_COPY.confirm}
      busyLabel={RECOVERY_COPY.busy}
      tone="primary"
      send={(signal) => client[post](user.id, signal)}
      saved={setMade}
      unknown={copy.unknown(user.name)}
      onClose={onClose}
      onSettled={onSettled}
    >
      {copy.lines(user.name).map((line) => <p key={line}>{line}</p>)}
    </AccountDialog>
  );
}
