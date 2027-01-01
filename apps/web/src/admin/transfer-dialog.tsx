import { useCallback, useId, useLayoutEffect, useState } from 'react';
import type { AdminUsersResponse, DirectoryUser } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import type { ApiClient, ApiResult } from '../api/client.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { answeredData, retainedFailure, useShellData } from '../shell/shell-data.js';
import { AccountDialog, type AccountNotice } from './account-dialog.js';
import { STATUS_COPY } from './status-copy.js';
import { roleName } from './users-copy.js';
import './transfer-dialog.css';

const copy = STATUS_COPY.transfer;

const canReceive = (person: DirectoryUser): boolean => !person.breakGlass && person.status === 'active' && (person.role === 'administrator' || person.role === 'investigator');

/** The whole directory, page by page: a person who can receive the work may be on any of them. */
async function directory(client: ApiClient, signal: AbortSignal): Promise<ApiResult<readonly DirectoryUser[]>> {
  const people: DirectoryUser[] = [];
  let cursor: string | undefined;
  do {
    const page: ApiResult<AdminUsersResponse> = await boundedRead((own) => client.getAdminUsers(cursor, own), signal);
    if (!page.ok) return page;
    people.push(...page.value.items);
    cursor = page.value.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return { ok: true, value: people };
}

interface Props {
  readonly user: DirectoryUser;
  readonly onClose: () => void;
  readonly onSettled: (notice: AccountNotice) => void;
}

/** Asks who receives the investigations of a disabled account, and moves them. */
export function TransferDialog({ user, onClose, onSettled }: Props) {
  const client = useApiClient();
  const { me, refuseAdminRead } = useShellData();
  const id = useId();
  const [chosen, setChosen] = useState('');
  const load = useCallback((signal: AbortSignal) => directory(client, signal), [client]);
  const { state, reload } = useRequest(load);
  const people = answeredData(state)?.filter((person) => person.id !== user.id && canReceive(person));
  const failure = retainedFailure(state);
  // as for the transfer itself: a person who may no longer read this page keeps none of it
  useLayoutEffect(() => {
    if (failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED') refuseAdminRead?.(failure);
    else if (failure?.code === 'CONFLICT' && failure.details?.reason === 'read-access-changed') onSettled({ kind: 'access-changed' });
  }, [failure, refuseAdminRead, onSettled]);
  const recipient = people?.find((person) => person.id === chosen);
  return (
    <AccountDialog
      user={user}
      title={copy.title}
      confirmLabel={copy.confirm}
      busyLabel={copy.busy}
      tone="primary"
      canConfirm={recipient !== undefined}
      send={(signal) => client.postAdminUserTransferInvestigations(user.id, { toUserId: chosen, expectedVersion: user.version }, signal)}
      saved={copy.saved(user.name, recipient?.name ?? '')}
      unknown={copy.unknown(user.name)}
      elsewhere={copy.elsewhere}
      notRecorded={copy.notRecorded}
      onClose={onClose}
      onSettled={onSettled}
    >
      <p>{copy.line(user.name, user.signInName ?? '')}</p>
      {failure !== undefined ? (
        <FailureBox failure={failure} retry={{ name: RETRY_NAMES.users, run: reload }} />
      ) : people === undefined ? (
        <p role="status">{copy.reading}</p>
      ) : people.length === 0 ? (
        <p role="status">{copy.nobody}</p>
      ) : (
        <div className="transfer-to">
          <label htmlFor={id}>{copy.to}</label>
          <select id={id} value={chosen} onChange={(event) => setChosen(event.target.value)}>
            <option value="" disabled>
              {copy.choose}
            </option>
            {people.map((person) => (
              <option key={person.id} value={person.id}>
                {copy.recipient(person.name, person.signInName ?? '', roleName(person.role))}
              </option>
            ))}
          </select>
        </div>
      )}
      {recipient !== undefined && recipient.id === answeredData(me)?.principal.id ? <p role="status">{copy.own(user.name)}</p> : null}
    </AccountDialog>
  );
}
