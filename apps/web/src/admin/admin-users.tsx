import { useCallback, useLayoutEffect } from 'react';
import type { DirectoryUser } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { NotFound } from '../shell/not-found.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, retainedFailure, useAdministrationWhenProvided, useShellData } from '../shell/shell-data.js';
import { USERS_COPY, roleName, statusName } from './users-copy.js';
import './admin-users.css';

function Row({ user }: { readonly user: DirectoryUser }) {
  return (
    <tr>
      <th scope="row">
        <span className="admin-user-name">{user.name}</span>
        <span className="admin-user-email">{user.email ?? USERS_COPY.noEmail}</span>
      </th>
      <td>{roleName(user.role)}</td>
      <td><span className={`pill ${user.status === 'active' ? 'pill-connected' : 'pill-unavailable'}`}>{statusName(user.status)}</span></td>
    </tr>
  );
}

function Directory() {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminUsers(undefined, own), signal), [client]);
  const { state, reload } = useRequest(load);
  const { reloadMe, refuseAdminRead } = useShellData();
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  const refused = failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED';
  useLayoutEffect(() => {
    if (failure !== undefined && refused) refuseAdminRead?.(failure);
  }, [failure, refused, refuseAdminRead]);
  if (failure !== undefined && (refused || answer === undefined)) return <FailureBox failure={failure} retry={{ name: RETRY_NAMES.users, run: refused ? reloadMe : reload }} />;
  if (answer === undefined) return <p role="status">{USERS_COPY.loading}</p>;
  return (
    <section className="admin-user-list">
      <table aria-label={USERS_COPY.table}>
        <thead>
          <tr>
            <th scope="col">Name / email</th>
            <th scope="col">Role</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {answer.items.map((user) => <Row key={user.id} user={user} />)}
        </tbody>
      </table>
    </section>
  );
}

export function AdminUsers() {
  const { me, reloadMe, adminRefusal } = useShellData();
  const allowed = useAdministrationWhenProvided();
  if (adminRefusal !== undefined) return <FailureBox failure={adminRefusal} retry={{ name: RETRY_NAMES.users, run: reloadMe }} />;
  if (me.phase === 'loading' || me.phase === 'idle') return <p role="status">Loading</p>;
  if (!allowed || me.phase !== 'ready') return <NotFound hideSource />;
  // another person or another role reads the directory afresh and keeps nothing of the last one
  const version = JSON.stringify([me.data.principal.id, me.data.identityMode, me.data.principal.role, me.data.sources]);
  return (
    <>
      <PageHeading title={USERS_COPY.title} source={null} focused />
      <Directory key={version} />
    </>
  );
}
