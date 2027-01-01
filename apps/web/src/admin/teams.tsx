import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AdminTeam, AdminTeamsResponse } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { answeredData, retainedFailure, useShellData } from '../shell/shell-data.js';
import { formatUtcUnzoned } from '../sources/health-facts.js';
import { AdminTabs, type AdminViews } from './admin-tabs.js';
import { TeamDeleteDialog, TeamNameDialog, type TeamNotice } from './team-dialogs.js';
import { TeamMembers } from './team-members.js';
import { TEAMS_COPY } from './teams-copy.js';
import { USERS_COPY } from './users-copy.js';
import './admin-users.css';

function shownDate(at: string | null, withTime: boolean) {
  if (at === null) return TEAMS_COPY.noDate;
  const [date, time] = formatUtcUnzoned(Date.parse(at)).split(', ');
  return <time dateTime={at}>{withTime ? `${date} ${time?.slice(0, 5)} UTC` : date}</time>;
}

interface RowProps {
  readonly team: AdminTeam;
  readonly sso: boolean;
  readonly onMembers: (team: AdminTeam, opener: HTMLButtonElement) => void;
  readonly onManage: (verb: 'rename' | 'delete', team: AdminTeam, opener: HTMLButtonElement) => void;
}

function Row({ team, sso, onMembers, onManage }: RowProps) {
  const action = (verb: 'rename' | 'delete', word: string) => (
    <button type="button" className="admin-row-action" aria-label={`${word} ${team.name}`} onClick={(event) => onManage(verb, team, event.currentTarget)}>
      {word}
    </button>
  );
  return (
    <tr>
      <th scope="row">{team.name}</th>
      <td>{team.memberCount}</td>
      <td>{shownDate(sso ? team.syncedAt : team.createdAt, sso)}</td>
      {sso ? <td className="admin-team-readonly">{TEAMS_COPY.readOnly}</td> : null}
      <td>
        {sso ? null : (
          <>
            {action('rename', TEAMS_COPY.manage.rename)}
            <span className="admin-row-dot" aria-hidden="true">·</span>
          </>
        )}
        <button type="button" className="admin-row-action" aria-label={`${TEAMS_COPY.members.title} ${team.name}`} onClick={(event) => onMembers(team, event.currentTarget)}>
          {TEAMS_COPY.members.open}
        </button>
        {sso ? null : (
          <>
            <span className="admin-row-dot" aria-hidden="true">·</span>
            {action('delete', TEAMS_COPY.manage.remove)}
          </>
        )}
      </td>
    </tr>
  );
}

function Table({ answer, onMembers, onManage }: { readonly answer: AdminTeamsResponse } & Pick<RowProps, 'onMembers' | 'onManage'>) {
  const sso = answer.mode === 'sso';
  const copy = sso ? TEAMS_COPY.sso : TEAMS_COPY.local;
  return (
    <section className={sso ? 'admin-user-list admin-team-sso' : 'admin-user-list admin-team-local'}>
      <table className="admin-team-table" aria-label={TEAMS_COPY.tab}>
        <thead>
          <tr>
            {copy.columns.map((column) => <th key={column} scope="col">{column}</th>)}
            {sso ? <th scope="col" aria-label={TEAMS_COPY.readOnly} /> : null}
            <th scope="col">{TEAMS_COPY.actions}</th>
          </tr>
        </thead>
        <tbody>
          {answer.items.map((team) => <Row key={team.id} team={team} sso={sso} onMembers={onMembers} onManage={onManage} />)}
        </tbody>
      </table>
    </section>
  );
}

interface PageProps {
  readonly cursor: string | undefined;
  /** True for a page reached by Next or Previous: its first control takes the focus. */
  readonly paged: boolean;
  readonly previous: (() => void) | undefined;
  readonly advance: (cursor: string) => void;
  readonly restart: () => void;
  readonly views: AdminViews;
  readonly onTotal: (total: number) => void;
}

function Page({ cursor, paged, previous, advance, restart, views, onTotal }: PageProps) {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminTeams(cursor, own), signal), [client, cursor]);
  const { state, reload } = useRequest(load);
  const { reloadMe, refuseAdminRead } = useShellData();
  const controls = useRef<HTMLDivElement>(null);
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  const refused = failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED';
  useLayoutEffect(() => {
    if (failure !== undefined && refused) refuseAdminRead?.(failure);
  }, [failure, refused, refuseAdminRead]);
  const total = answer?.total.value;
  useEffect(() => {
    if (total !== undefined) onTotal(total);
  }, [total, onTotal]);
  const opener = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState<AdminTeam>();
  const [gone, setGone] = useState(false);
  const [late, setLate] = useState<string>();
  const openMembers = useCallback((team: AdminTeam, button: HTMLButtonElement) => {
    opener.current = button;
    setGone(false);
    setLate(undefined);
    setOpen(team);
  }, []);
  const [managing, setManaging] = useState<{ readonly verb: 'create' } | { readonly verb: 'rename' | 'delete'; readonly team: AdminTeam }>();
  const [said, setSaid] = useState<TeamNotice>();
  const create = useRef<HTMLButtonElement>(null);
  const startAgain = useRef<HTMLButtonElement>(null);
  const manager = useRef<HTMLButtonElement | null>(null);
  const manage = useCallback((verb: 'create' | 'rename' | 'delete', team: AdminTeam | undefined, button: HTMLButtonElement) => {
    manager.current = button;
    setOpen(undefined);
    setGone(false);
    setSaid(undefined);
    setLate(undefined);
    setManaging(verb === 'create' || team === undefined ? { verb: 'create' } : { verb, team });
  }, []);
  const closeManaging = () => {
    setManaging(undefined);
    // the row's button may be gone with its team, and all of the list with its page
    (manager.current?.isConnected === true ? manager.current : (create.current ?? startAgain.current))?.focus();
  };
  const settle = (notice: TeamNotice) => {
    closeManaging();
    if (managing?.verb === 'delete' && notice.kind === 'saved') create.current?.focus();
    setSaid(notice);
    reload();
  };
  const closeMembers = () => {
    setOpen(undefined);
    opener.current?.focus();
  };
  const onGone = useCallback(() => {
    setOpen(undefined);
    setGone(true);
    reload();
  }, [reload]);
  const onLate = (team: AdminTeam, outcome: 'saved' | 'not-saved' | 'unknown') => {
    if (outcome !== 'saved') setLate(outcome === 'unknown' ? TEAMS_COPY.change.lateUnknown(team.name) : TEAMS_COPY.change.lateNotSaved(team.name));
    reload();
  };
  const focused = useRef(false);
  useEffect(() => {
    if (!paged || focused.current || answer === undefined) return;
    focused.current = true;
    controls.current?.querySelector<HTMLElement>('.admin-users-pages button')?.focus();
  }, [paged, answer]);
  const next = answer?.nextCursor ?? null;
  // a page the list has moved off holds no team: what is kept of it would name a version already refused
  const held = (team: AdminTeam): AdminTeam | null => (failure?.code === 'CURSOR_INVALIDATED' ? null : (answer?.items.find((each) => each.id === team.id) ?? null));
  const body = () => {
    if (failure?.code === 'CURSOR_INVALIDATED') {
      return (
        <>
          <AdminTabs {...views} />
          <p role="alert">{TEAMS_COPY.listChanged}</p>
          <button
            ref={startAgain}
            type="button"
            className="secondary"
            onClick={() => {
              restart();
              // on the first page the cursor stays as it is, so the read is asked for here
              if (cursor === undefined) reload();
            }}
          >
            {USERS_COPY.startAgain}
          </button>
        </>
      );
    }
    // nothing of an earlier answer stays once the person is refused
    if (failure !== undefined && (refused || answer === undefined)) {
      return (
        <>
          <AdminTabs {...views} />
          <FailureBox failure={failure} retry={{ name: RETRY_NAMES.teams, run: refused ? reloadMe : reload }} />
        </>
      );
    }
    return (
      <>
        <div className="admin-users-toolbar">
          <AdminTabs {...views} />
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setSaid(undefined);
              reload();
            }}
          >
            {TEAMS_COPY.refresh}
          </button>
          {answer?.mode === 'user_based' ? (
            <button ref={create} type="button" className="primary" onClick={(event) => manage('create', undefined, event.currentTarget)}>
              {TEAMS_COPY.manage.create}
            </button>
          ) : null}
        </div>
        {failure === undefined ? null : <FailureBox failure={failure} prefix={TEAMS_COPY.refreshFailed} retry={{ name: RETRY_NAMES.teams, run: reload }} />}
        {gone ? <p role="alert">{TEAMS_COPY.teamGone}</p> : null}
        {late === undefined ? null : <p role="alert">{late}</p>}
        {said === undefined || state.phase !== 'ready' || failure !== undefined ? null : <p role="status">{said.text}</p>}
        {state.phase === 'loading' ? <p role="status">{answer === undefined ? TEAMS_COPY.loading : USERS_COPY.refreshing}</p> : null}
        {answer === undefined ? null : (
          <>
            {answer.mode === 'sso' ? <p className="admin-team-banner">{TEAMS_COPY.sso.line}</p> : null}
            {answer.total.value === 0 ? <p>{answer.mode === 'sso' ? TEAMS_COPY.sso.none : TEAMS_COPY.local.none}</p> : <Table answer={answer} onMembers={openMembers} onManage={manage} />}
            {answer.mode === 'sso' ? null : <p className="admin-user-line">{TEAMS_COPY.local.line}</p>}
          </>
        )}
        {previous === undefined && next === null ? null : (
          <nav className="admin-users-pages" aria-label={TEAMS_COPY.pages}>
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
      </>
    );
  };
  // a dialog and the panel stay as they are while the list under them is read again or has moved on: what was typed is not lost
  return (
    <div className="admin-users-page" ref={controls}>
      <Fragment key="list">{body()}</Fragment>
      {open === undefined || refused ? null : <TeamMembers key={open.id} team={open} onClose={closeMembers} onGone={onGone} onChanged={reload} onLate={(outcome) => onLate(open, outcome)} />}
      {managing === undefined || refused ? null : managing.verb === 'delete' ? (
        <TeamDeleteDialog key="delete" deleting={managing.team} team={held(managing.team)} onClose={closeManaging} onSettled={settle} onReload={reload} reading={state.phase === 'loading'} />
      ) : (
        <TeamNameDialog
          key="name"
          renaming={managing.verb === 'rename' ? managing.team : undefined}
          team={managing.verb === 'rename' ? held(managing.team) : undefined}
          onClose={closeManaging}
          onSettled={settle}
          onReload={reload}
          reading={state.phase === 'loading'}
        />
      )}
    </div>
  );
}

export function Teams({ views, onTotal }: Pick<PageProps, 'views' | 'onTotal'>) {
  const [{ pages, moved }, setStack] = useState<{ readonly pages: readonly string[]; readonly moved: boolean }>({ pages: [], moved: false });
  const cursor = pages.at(-1);
  return (
    <Page
      key={cursor ?? ''}
      cursor={cursor}
      paged={moved}
      previous={cursor === undefined ? undefined : () => setStack((held) => ({ pages: held.pages.slice(0, -1), moved: true }))}
      advance={(token) => setStack((held) => ({ pages: [...held.pages, token], moved: true }))}
      restart={() => setStack({ pages: [], moved: true })}
      views={views}
      onTotal={onTotal}
    />
  );
}
