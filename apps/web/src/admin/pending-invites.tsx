import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import type { AdminInviteRow } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { answeredData, retainedFailure, useShellData } from '../shell/shell-data.js';
import { formatUtcUnzoned } from '../sources/health-facts.js';
import { AdminTabs, type AdminViews } from './admin-tabs.js';
import { InviteUserDialog } from './invite-user.js';
import { INVITE_COPY, PENDING_COPY } from './invites-copy.js';
import { USERS_COPY, roleName } from './users-copy.js';

function When({ at, prefix }: { readonly at: string; readonly prefix?: string }) {
  const [date, time] = formatUtcUnzoned(Date.parse(at)).split(', ');
  return (
    <time dateTime={at}>
      <span className="admin-user-source">{prefix ?? date}</span>
      <span className="admin-user-source">{prefix === undefined ? `${time?.slice(0, 5)} UTC` : date}</span>
    </time>
  );
}

function Row({ invite }: { readonly invite: AdminInviteRow }) {
  return (
    <tr>
      <th scope="row">{invite.email ?? invite.signInName}</th>
      <td>{roleName(invite.role)}</td>
      <td>{invite.issuer.kind === 'host' ? PENDING_COPY.host : invite.issuer.name}</td>
      <td>{invite.expired ? <When at={invite.expiresAt} prefix={PENDING_COPY.expired} /> : <When at={invite.expiresAt} />}</td>
      <td>{invite.usedAt === null ? PENDING_COPY.unused : <When at={invite.usedAt} />}</td>
      <td>{invite.usedAt === null ? null : <span className="admin-user-email">{PENDING_COPY.used}</span>}</td>
    </tr>
  );
}

interface PageProps {
  readonly cursor: string | undefined;
  readonly previous: (() => void) | undefined;
  readonly advance: (cursor: string) => void;
  readonly restart: () => void;
  readonly views: AdminViews;
  readonly onOpen: (count: number) => void;
}

function Page({ cursor, previous, advance, restart, views, onOpen }: PageProps) {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminInvites(cursor, own), signal), [client, cursor]);
  const { state, reload } = useRequest(load);
  const { reloadMe, refuseAdminRead } = useShellData();
  const [inviting, setInviting] = useState(false);
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  const refused = failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED';
  useLayoutEffect(() => {
    if (failure !== undefined && refused) refuseAdminRead?.(failure);
  }, [failure, refused, refuseAdminRead]);
  const open = answer?.open.value;
  useEffect(() => {
    if (open !== undefined) onOpen(open);
  }, [open, onOpen]);
  if (failure?.code === 'CURSOR_INVALIDATED') {
    return (
      <>
        <AdminTabs {...views} />
        <p role="alert">{PENDING_COPY.changed}</p>
        <button type="button" className="secondary" onClick={restart}>
          {USERS_COPY.startAgain}
        </button>
      </>
    );
  }
  // nothing of an earlier answer stays once the person is refused or their access has changed
  const changed = failure?.code === 'CONFLICT' && 'details' in failure && failure.details?.reason === 'read-access-changed';
  if (failure !== undefined && (refused || changed || answer === undefined)) {
    return (
      <>
        <AdminTabs {...views} />
        <FailureBox failure={failure} retry={{ name: RETRY_NAMES.users, run: refused || changed ? reloadMe : reload }} />
      </>
    );
  }
  const next = answer?.nextCursor ?? null;
  return (
    <div className="admin-users-page">
      <div className="admin-users-toolbar">
        <AdminTabs {...views} />
        <button type="button" className="secondary" onClick={reload}>
          {USERS_COPY.refresh}
        </button>
        <button type="button" className="primary" onClick={() => setInviting(true)}>
          {INVITE_COPY.open}
        </button>
      </div>
      {failure === undefined ? null : <FailureBox failure={failure} prefix={USERS_COPY.refreshFailed} retry={{ name: RETRY_NAMES.users, run: reload }} />}
      {state.phase === 'loading' ? <p role="status">{answer === undefined ? PENDING_COPY.loading : USERS_COPY.refreshing}</p> : null}
      {answer === undefined ? null : answer.items.length === 0 ? (
        <p>{PENDING_COPY.none}</p>
      ) : (
        <section className="admin-user-list">
          <table aria-label={PENDING_COPY.tab}>
            <thead>
              <tr>
                {PENDING_COPY.columns.map((column) => <th key={column} scope="col">{column}</th>)}
                <th scope="col" aria-label={PENDING_COPY.state} />
              </tr>
            </thead>
            <tbody>
              {answer.items.map((invite) => <Row key={invite.id} invite={invite} />)}
            </tbody>
          </table>
        </section>
      )}
      {answer?.olderNotShown === true ? <p className="admin-user-line">{PENDING_COPY.older}</p> : null}
      {previous === undefined && next === null ? null : (
        <nav className="admin-users-pages" aria-label={USERS_COPY.pages}>
          {previous === undefined ? null : (
            <button type="button" className="secondary" onClick={previous}>
              {USERS_COPY.previous}
            </button>
          )}
          {next === null ? null : (
            <button type="button" className="secondary" onClick={() => advance(next)}>
              {USERS_COPY.next}
            </button>
          )}
        </nav>
      )}
      <p className="admin-user-line">{PENDING_COPY.links}</p>
      {inviting ? <InviteUserDialog onClose={() => { setInviting(false); reload(); }} /> : null}
    </div>
  );
}

export function PendingInvites({ views, onOpen }: { readonly views: AdminViews; readonly onOpen: (count: number) => void }) {
  const [pages, setPages] = useState<readonly string[]>([]);
  const cursor = pages.at(-1);
  return (
    <Page
      key={cursor ?? ''}
      cursor={cursor}
      previous={cursor === undefined ? undefined : () => setPages((held) => held.slice(0, -1))}
      advance={(token) => setPages((held) => [...held, token])}
      restart={() => setPages([])}
      views={views}
      onOpen={onOpen}
    />
  );
}
