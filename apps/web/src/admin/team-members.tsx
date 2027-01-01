import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import type { AdminTeam, AdminTeamMember } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { answeredData, retainedFailure, useShellData } from '../shell/shell-data.js';
import { formatUtcUnzoned } from '../sources/health-facts.js';
import { SidePanel } from './side-panel.js';
import { TEAMS_COPY } from './teams-copy.js';
import { roleName, statusName, USERS_COPY } from './users-copy.js';

function Member({ person, sso }: { readonly person: AdminTeamMember; readonly sso: boolean }) {
  const [date, time] = person.syncedAt === null ? [] : formatUtcUnzoned(Date.parse(person.syncedAt)).split(', ');
  const called = person.signInName ?? person.email;
  return (
    <li>
      <p>{`${person.name} · ${roleName(person.role)}`}</p>
      <p className="admin-user-line">
        {called === null ? null : `${called} · `}
        {statusName(person.locked ? 'locked' : person.status)}
      </p>
      {sso ? (
        <p className="admin-user-line">
          {TEAMS_COPY.members.named} {date === undefined ? TEAMS_COPY.noDate : <time dateTime={person.syncedAt ?? undefined}>{`${date} ${time?.slice(0, 5)} UTC`}</time>}
        </p>
      ) : null}
    </li>
  );
}

interface Props {
  readonly team: AdminTeam;
  readonly onClose: () => void;
  /** The team is no longer one the list can open. */
  readonly onGone: () => void;
}

/** The people in one team, beside the list. Nothing of them is held once the panel closes or the read is refused. */
export function TeamMembers({ team, onClose, onGone }: Props) {
  const client = useApiClient();
  const [pages, setPages] = useState<readonly string[]>([]);
  const cursor = pages.at(-1);
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminTeamMembers(team.id, cursor, own), signal), [client, team.id, cursor]);
  const { state, reload } = useRequest(load);
  const { reloadMe, refuseAdminRead } = useShellData();
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  const refused = failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED';
  useLayoutEffect(() => {
    if (failure !== undefined && refused) refuseAdminRead?.(failure);
  }, [failure, refused, refuseAdminRead]);
  const gone = failure?.code === 'NOT_FOUND';
  useEffect(() => {
    if (gone) onGone();
  }, [gone, onGone]);
  const title = `${TEAMS_COPY.members.title} ${team.name}`;
  const body = () => {
    if (failure?.code === 'CURSOR_INVALIDATED') {
      return (
        <>
          <p role="alert">{TEAMS_COPY.members.listChanged}</p>
          <button type="button" className="secondary" onClick={() => (cursor === undefined ? reload() : setPages([]))}>
            {USERS_COPY.startAgain}
          </button>
        </>
      );
    }
    if (failure !== undefined) return <FailureBox failure={failure} retry={{ name: RETRY_NAMES.teamMembers, run: refused ? reloadMe : reload }} />;
    if (state.phase === 'loading' || answer === undefined) return <p role="status">{TEAMS_COPY.members.loading}</p>;
    const next = answer.nextCursor;
    return (
      <>
        {answer.total.value === 0 ? <p>{TEAMS_COPY.members.none}</p> : <ul>{answer.items.map((person) => <Member key={person.id} person={person} sso={answer.mode === 'sso'} />)}</ul>}
        {cursor === undefined && next === null ? null : (
          <nav className="admin-users-pages" aria-label={TEAMS_COPY.members.pages}>
            {cursor === undefined ? null : (
              <button type="button" className="secondary" onClick={() => setPages(pages.slice(0, -1))}>
                {USERS_COPY.previous}
              </button>
            )}
            {next === null ? null : (
              <button type="button" className="secondary" onClick={() => setPages([...pages, next])}>
                {USERS_COPY.next}
              </button>
            )}
          </nav>
        )}
      </>
    );
  };
  return (
    <SidePanel title={title} closeLabel={TEAMS_COPY.members.close} focusKey={team.id} className="access-panel team-members" onClose={onClose}>
      {body()}
    </SidePanel>
  );
}
