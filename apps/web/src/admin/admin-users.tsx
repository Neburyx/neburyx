import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { AdminUsersResponse, DirectoryUser } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { NotFound } from '../shell/not-found.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, retainedFailure, useAdministrationWhenProvided, useShellData } from '../shell/shell-data.js';
import { AccessDrawer } from './access-drawer.js';
import { PAGE_LINES, USERS_COPY, roleName, statusName } from './users-copy.js';
import './admin-users.css';

function Row({ user, onView }: { readonly user: DirectoryUser; readonly onView: (opener: HTMLButtonElement) => void }) {
  return (
    <tr>
      <th scope="row">
        <span className="admin-user-name">{user.name}</span>
        <span className="admin-user-email">{user.email ?? USERS_COPY.noEmail}</span>
      </th>
      <td>{roleName(user.role)}</td>
      <td><span className={`pill ${user.status === 'active' ? 'pill-connected' : 'pill-unavailable'}`}>{statusName(user.status)}</span></td>
      <td>{user.sources.length === 0 ? USERS_COPY.noSources : user.sources.map((source) => <span key={source.sourceId} className="admin-user-source">{source.name}</span>)}</td>
      <td>
        <button type="button" className="admin-user-view" aria-label={`${USERS_COPY.viewAccess} of ${user.name}`} onClick={(event) => onView(event.currentTarget)}>
          {USERS_COPY.viewAccess}
        </button>
      </td>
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
  return <Table answer={answer} />;
}

function Table({ answer }: { readonly answer: AdminUsersResponse }) {
  const [viewed, setViewed] = useState<string>();
  const opener = useRef<HTMLButtonElement | null>(null);
  // the drawer holds only an ID, so a fresh answer without that account closes it and keeps none of its details
  const person = answer.items.find((user) => user.id === viewed);
  const close = useCallback(() => setViewed(undefined), []);
  return (
    <>
      <p className="admin-user-line">{USERS_COPY.sourcesLine}</p>
      <section className="admin-user-list">
        <table aria-label={USERS_COPY.table}>
          <thead>
            <tr>
              <th scope="col">Name / email</th>
              <th scope="col">Role</th>
              <th scope="col">Status</th>
              <th scope="col">Assigned sources</th>
              <th scope="col">Access</th>
            </tr>
          </thead>
          <tbody>
            {answer.items.map((user) => (
              <Row
                key={user.id}
                user={user}
                onView={(button) => {
                  opener.current = button;
                  setViewed(user.id);
                }}
              />
            ))}
          </tbody>
        </table>
      </section>
      {person === undefined ? null : <AccessDrawer user={person} mode={answer.mode} returnTo={opener} onClose={close} />}
    </>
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
      <PageHeading title={USERS_COPY.title} source={null} focused {...(me.data.identityMode === 'none' ? {} : { description: PAGE_LINES[me.data.identityMode] })} />
      <Directory key={version} />
    </>
  );
}
