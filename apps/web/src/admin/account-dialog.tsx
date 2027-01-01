import { useState, type ReactNode } from 'react';
import type { AdminAccountSaved, DirectoryUser } from '@neburyx/contracts';
import type { ApiFailure, ApiResult } from '../api/client.js';
import { boundedRead } from '../api/read-wait.js';
import { UNEXPECTED } from '../api/use-request.js';
import { ConfirmDialog } from '../lifecycle/confirm-dialog.js';
import { messageOf } from '../lifecycle/status-flow.js';
import { useShellData } from '../shell/shell-data.js';
import { ROLE_COPY } from './role-copy.js';

/** What a change of an account came to, as the page says it once the dialog is gone. */
export type AccountNotice =
  | { readonly kind: 'saved' | 'gone' | 'unknown'; readonly text: string }
  /** `text` where the change says what did not happen in words of its own. */
  | { readonly kind: 'elsewhere'; readonly text?: string }
  | { readonly kind: 'access-changed' }
  | { readonly kind: 'refused'; readonly text: string }
  | { readonly kind: 'last-administrator'; readonly userId: string; readonly text: string };

/** The answers that say for certain that nothing was stored: the dialog stays and offers the same change again. */
const NOT_STORED: ReadonlySet<ApiFailure['code']> = new Set<ApiFailure['code']>(['AUDIT_UNAVAILABLE', 'RATE_LIMITED', 'INVALID_REQUEST']);

/** The conflicts that say why this change cannot be made, where any other says the account moved. */
const ABOUT_THE_ASK: ReadonlySet<string> = new Set(['sign-in-name-in-use', 'invite-open', 'key-mismatch', 'not-editable']);

interface Props<Value> {
  readonly user: DirectoryUser;
  readonly title: string;
  readonly confirmLabel: string;
  readonly busyLabel: string;
  readonly tone?: 'primary';
  readonly send: (signal: AbortSignal) => Promise<ApiResult<Value>>;
  /** What the page says once the change is stored, or what takes the answer where the dialog goes on with it. */
  readonly saved: string | ((value: Value) => void);
  /** What the page says where no answer told whether it was. */
  readonly unknown: string;
  readonly onClose: () => void;
  readonly onSettled: (notice: AccountNotice) => void;
  readonly children: ReactNode;
  /** False while there is nothing to send yet. */
  readonly canConfirm?: boolean;
  /** What is said where the account moved, and where the change could not be recorded, in place of the usual words. */
  readonly elsewhere?: string;
  readonly notRecorded?: string;
}

/** Asks before a change of one account, sends it and says what came of it. */
export function AccountDialog<Value = AdminAccountSaved>({ user, title, confirmLabel, busyLabel, tone, send, saved, unknown, onClose, onSettled, children, canConfirm = true, elsewhere, notRecorded }: Props<Value>) {
  const { refuseAdminRead } = useShellData();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const confirm = async () => {
    setBusy(true);
    setProblem(undefined);
    const result = await boundedRead(send).catch(() => UNEXPECTED);
    setBusy(false);
    // of the caller's own account too: their sessions have ended, so the list read that follows is refused and signs the page out
    if (result.ok) return typeof saved === 'string' ? onSettled({ kind: 'saved', text: saved }) : saved(result.value);
    const { failure } = result;
    if (failure.code === 'ACCESS_DENIED' || failure.code === 'UNAUTHENTICATED') {
      refuseAdminRead?.(failure);
      return;
    }
    if (failure.code === 'CONFLICT') {
      const reason = 'details' in failure ? failure.details?.reason : undefined;
      if (reason === 'read-access-changed') return onSettled({ kind: 'access-changed' });
      if (reason === 'last-administrator') return onSettled({ kind: 'last-administrator', userId: user.id, text: ROLE_COPY.lastAdministrator(user.name) });
      return onSettled(reason !== undefined && ABOUT_THE_ASK.has(reason) ? { kind: 'refused', text: messageOf(failure) } : { kind: 'elsewhere', ...(elsewhere === undefined ? {} : { text: elsewhere }) });
    }
    if (failure.code === 'NOT_FOUND') return onSettled({ kind: 'gone', text: ROLE_COPY.gone(user.name) });
    if (NOT_STORED.has(failure.code)) return setProblem(failure.code === 'AUDIT_UNAVAILABLE' && notRecorded !== undefined ? notRecorded : messageOf(failure));
    onSettled({ kind: 'unknown', text: unknown });
  };
  return (
    <ConfirmDialog
      title={title}
      confirmLabel={problem === undefined ? confirmLabel : ROLE_COPY.retry}
      busyLabel={busyLabel}
      busy={busy}
      canConfirm={canConfirm}
      initialFocus="cancel"
      lockWhileBusy
      dialogClassName="sheet rename-dialog confirm-dialog admin-account-dialog"
      onConfirm={() => void confirm()}
      onClose={onClose}
      {...(tone === undefined ? {} : { tone })}
      {...(problem === undefined ? {} : { message: problem })}
    >
      {children}
      <p className="admin-dialog-recorded">{ROLE_COPY.recorded}</p>
    </ConfirmDialog>
  );
}
