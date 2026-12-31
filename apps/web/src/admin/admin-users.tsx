import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DirectoryUser } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { NotFound } from '../shell/not-found.js';
import { PageHeading } from '../shell/page-heading.js';
import { formatUtcUnzoned } from '../sources/health-facts.js';
import { answeredData, retainedFailure, useAdministrationWhenProvided, useShellData } from '../shell/shell-data.js';
import type { AdminView, AdminViews } from './admin-tabs.js';
import { AdminTabs } from './admin-tabs.js';
import { PendingInvites } from './pending-invites.js';
import { useReadAgain } from './use-read-again.js';
import { Teams } from './teams.js';
import { TEAMS_COPY } from './teams-copy.js';
import { AccessDrawer, type OwnAccess } from './access-drawer.js';
import { InviteUserDialog } from './invite-user.js';
import { INVITE_COPY } from './invites-copy.js';
import { ROLE_COPY } from './role-copy.js';
import { ChangedElsewhere } from './changed-elsewhere.js';
import { RoleDialog, RoleSelect, type Role } from './role-change.js';
import type { AccountNotice } from './account-dialog.js';
import { RecoveryDialog } from './recovery-link.js';
import { AccountMenu, StatusDialog, type AccountVerb } from './status-change.js';
import { TransferDialog } from './transfer-dialog.js';
import { GRANTS_COPY } from './grants-copy.js';
import { PAGE_LINES, USERS_COPY, roleName, shownStatus, statusName } from './users-copy.js';
import { RolePermissions } from './role-permissions.js';
import './admin-users.css';

/** What is said above the page once it may have started again with another access of the caller's own. */
type PageNotice = OwnAccess | 'change-refused';

const PILLS = { active: 'pill-connected', locked: 'pill-locked', disabled: 'pill-unavailable' } as const;

function LastActive({ at }: { readonly at: string | null }) {
  if (at === null) return <>{USERS_COPY.never}</>;
  const [date, time] = formatUtcUnzoned(Date.parse(at)).split(', ');
  return (
    <time dateTime={at}>
      <span className="admin-user-source">{date}</span>
      <span className="admin-user-source">{time?.slice(0, 5)} UTC</span>
    </time>
  );
}

/** An address that may break after its @ or a dot, and nowhere else. */
function Address({ value }: { readonly value: string }) {
  return value.split(/(?<=[@.])/u).map((part, index) => (
    <Fragment key={index}>
      {index === 0 ? null : <wbr />}
      {part}
    </Fragment>
  ));
}

interface RowProps {
  readonly user: DirectoryUser;
  readonly userBased: boolean;
  readonly viewed: boolean;
  readonly refused: boolean;
  /** True while the list is being read or could not be: its versions may be old, so no change starts from them. */
  readonly waiting: boolean;
  readonly onView: (opener: HTMLButtonElement) => void;
  readonly onRole: (role: Role, control: HTMLSelectElement) => void;
  readonly onStatus: (verb: AccountVerb, button: HTMLButtonElement) => void;
}

function Row({ user, userBased, viewed, refused, waiting, onView, onRole, onStatus }: RowProps) {
  const status = shownStatus(user);
  return (
    <tr className={viewed ? 'admin-user-viewed' : undefined}>
      <th scope="row">
        <span className="admin-user-name">{user.name}</span>
        <span className="admin-user-email">{user.breakGlass ? USERS_COPY.breakGlassLine : user.email === null ? USERS_COPY.noEmail : <Address value={user.email} />}</span>
        {user.breakGlass ? <span className="pill pill-locked">{USERS_COPY.breakGlass}</span> : null}
      </th>
      {userBased ? <td>{user.signInName ?? USERS_COPY.noSources}</td> : null}
      <td>{userBased && !user.breakGlass ? <RoleSelect user={user} refused={refused} waiting={waiting} onPick={onRole} /> : roleName(user.role)}</td>
      <td><span className={`pill ${PILLS[status]}`}>{statusName(status)}</span></td>
      <td><LastActive at={user.lastActiveAt} /></td>
      <td>{user.sources.length === 0 ? USERS_COPY.noSources : user.sources.map((source) => <span key={source.sourceId} className="admin-user-source">{source.name}</span>)}</td>
      <td>
        {user.breakGlass ? (
          <span className="admin-user-email">{USERS_COPY.notEditable}</span>
        ) : (
          <div className="admin-user-actions">
            <button type="button" className="admin-user-view" aria-label={`${USERS_COPY.viewAccess} of ${user.name}`} onClick={(event) => onView(event.currentTarget)}>
              {USERS_COPY.viewAccess}
            </button>
            {userBased ? <AccountMenu user={user} waiting={waiting} onPick={onStatus} /> : null}
          </div>
        )}
      </td>
    </tr>
  );
}

interface PageProps {
  readonly cursor: string | undefined;
  /** True for a page reached by Next or Previous: its first control takes the focus. */
  readonly paged: boolean;
  readonly previous: (() => void) | undefined;
  readonly advance: (cursor: string) => void;
  readonly restart: () => void;
  readonly onOwnAccess: (kind: PageNotice | undefined) => void;
  readonly views: AdminViews;
  readonly onCounts: (users: number, invites: number | undefined) => void;
  readonly onInvite: () => void;
  /** Goes up when the invite dialog closed with nothing made: the list is read again, since an unanswered create may have stored one. */
  readonly after: number;
}

function Page({ cursor, paged, previous, advance, restart, onOwnAccess, views, onCounts, onInvite, after }: PageProps) {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminUsers(cursor, own), signal), [client, cursor]);
  const { state, reload } = useRequest(load);
  const { reloadMe, refuseAdminRead } = useShellData();
  const [viewed, setViewed] = useState<string>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const [picked, setPicked] = useState<{ readonly user: DirectoryUser } & ({ readonly role: Role } | { readonly verb: AccountVerb })>();
  const [said, setSaid] = useState<AccountNotice>();
  const control = useRef<HTMLElement | null>(null);
  const controls = useRef<HTMLDivElement>(null);
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  const refused = failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED';
  const accessChanged = failure?.code === 'CONFLICT' && 'details' in failure && failure.details?.reason === 'read-access-changed';
  // after a change of access a plain read would draw the old rows again while it runs
  useReadAgain(after, accessChanged ? reloadMe : reload);
  useLayoutEffect(() => {
    if (failure !== undefined && refused) refuseAdminRead?.(failure);
  }, [failure, refused, refuseAdminRead]);
  const total = answer?.total.value;
  const openInvites = answer?.openInvites;
  useEffect(() => {
    if (total !== undefined) onCounts(total, openInvites);
  }, [total, openInvites, onCounts]);
  const focused = useRef(false);
  useEffect(() => {
    if (!paged || focused.current || answer === undefined) return;
    focused.current = true;
    controls.current?.querySelector<HTMLElement>('tbody button, .admin-users-pages button')?.focus();
  }, [paged, answer]);
  const dismissPicked = () => {
    setPicked(undefined);
    control.current?.focus();
  };
  const settlePicked = (notice: AccountNotice) => {
    dismissPicked();
    // the page may start again with the access the person now has, so the line is held above it
    if (notice.kind === 'access-changed') {
      onOwnAccess('change-refused');
      reloadMe();
      reload();
      return;
    }
    setSaid(notice);
    // a refusal leaves the list as it is; everything else may have changed it
    if (notice.kind !== 'last-administrator' && notice.kind !== 'elsewhere' && notice.kind !== 'refused') reload();
  };
  const close = () => {
    setViewed(undefined);
    opener.current?.focus();
  };
  if (failure?.code === 'CURSOR_INVALIDATED') {
    return (
      <>
        <p role="alert">{USERS_COPY.listChanged}</p>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            restart();
            reloadMe();
          }}
        >
          {USERS_COPY.startAgain}
        </button>
      </>
    );
  }
  // the last answer may name a source the person can no longer read, so none of it stays
  if (accessChanged) {
    return <FailureBox failure={failure} retry={{ name: RETRY_NAMES.users, run: reloadMe }} />;
  }
  if (failure !== undefined && (refused || answer === undefined)) return <FailureBox failure={failure} retry={{ name: RETRY_NAMES.users, run: refused ? reloadMe : reload }} />;
  if (answer === undefined) return <p role="status">{USERS_COPY.loading}</p>;
  // the drawer holds only an ID, so a fresh answer without that account closes it and keeps none of its details
  const person = answer.items.find((user) => user.id === viewed && !user.breakGlass);
  const userBased = answer.mode === 'user_based';
  const waiting = state.phase !== 'ready' || failure !== undefined;
  const next = answer.nextCursor;
  return (
    <div className="admin-users-page" ref={controls}>
      <div className="admin-users-toolbar">
        <AdminTabs {...views} users={answer.total.value} invites={answer.openInvites} />
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setViewed(undefined);
            setSaid(undefined);
            reload();
          }}
        >
          {USERS_COPY.refresh}
        </button>
        {userBased ? (
          <button
            type="button"
            className="primary"
            onClick={() => {
              setViewed(undefined);
              onInvite();
            }}
          >
            {INVITE_COPY.open}
          </button>
        ) : null}
      </div>
      <p className="admin-user-line">{USERS_COPY.sourcesLine}</p>
      {failure === undefined ? null : <FailureBox failure={failure} prefix={USERS_COPY.refreshFailed} retry={{ name: RETRY_NAMES.users, run: reload }} />}
      {state.phase === 'loading' ? <p role="status">{USERS_COPY.refreshing}</p> : null}
      {said === undefined ? null : said.kind === 'elsewhere' ? (
        <ChangedElsewhere
          className="admin-role-elsewhere"
          text={said.text ?? ROLE_COPY.elsewhere}
          disabled={state.phase === 'loading'}
          onReload={() => {
            setSaid(undefined);
            reload();
          }}
        />
      ) : said.kind === 'last-administrator' || said.kind === 'refused' ? (
        <p role="alert" className="admin-role-refused">{said.text}</p>
      ) : said.kind === 'access-changed' || state.phase !== 'ready' ? null : (
        // said once the read that follows the change ends, whether or not it succeeds: only a list that was read is spoken of
        <p role="status">{said.kind === 'unknown' && failure === undefined ? `${said.text} ${ROLE_COPY.listed}` : said.text}</p>
      )}
      <section className="admin-user-list">
        <table aria-label={USERS_COPY.table}>
          <thead>
            <tr>
              <th scope="col">Name / email</th>
              {userBased ? <th scope="col">Sign-in name</th> : null}
              <th scope="col">Role</th>
              <th scope="col">Status</th>
              <th scope="col">Last active (UTC)</th>
              <th scope="col">Assigned sources</th>
              <th scope="col">Access</th>
            </tr>
          </thead>
          <tbody>
            {answer.items.map((user) => (
              <Row
                key={user.id}
                user={user}
                userBased={userBased}
                viewed={user === person}
                refused={said?.kind === 'last-administrator' && said.userId === user.id}
                waiting={waiting}
                onRole={(role, select) => {
                  if (waiting) return;
                  control.current = select;
                  setSaid(undefined);
                  setViewed(undefined);
                  onOwnAccess(undefined);
                  setPicked({ user, role });
                }}
                onStatus={(verb, button) => {
                  control.current = button;
                  setSaid(undefined);
                  setViewed(undefined);
                  onOwnAccess(undefined);
                  setPicked({ user, verb });
                }}
                onView={(button) => {
                  opener.current = button;
                  onOwnAccess(undefined);
                  setViewed(user.id);
                }}
              />
            ))}
          </tbody>
        </table>
      </section>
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
      <RolePermissions />
      {picked === undefined || !userBased ? null : 'role' in picked ? (
        <RoleDialog user={picked.user} role={picked.role} onClose={dismissPicked} onSettled={settlePicked} />
      ) : picked.verb === 'password_reset' || picked.verb === 'mfa_reset' ? (
        <RecoveryDialog
          user={picked.user}
          purpose={picked.verb}
          onClose={dismissPicked}
          onSettled={settlePicked}
          onDone={() => {
            dismissPicked();
            reload();
          }}
        />
      ) : picked.verb === 'transfer' ? (
        <TransferDialog user={picked.user} onClose={dismissPicked} onSettled={settlePicked} />
      ) : (
        <StatusDialog user={picked.user} verb={picked.verb} onClose={dismissPicked} onSettled={settlePicked} />
      )}
      {person === undefined ? null : <AccessDrawer user={person} mode={answer.mode} onClose={close} onSaved={reload} onOwnAccess={onOwnAccess} />}
    </div>
  );
}

function Directory({ onOwnAccess, views, onCounts, onInvite, after }: Pick<PageProps, 'onOwnAccess' | 'views' | 'onCounts' | 'onInvite' | 'after'>) {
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
      onOwnAccess={onOwnAccess}
      views={views}
      onCounts={onCounts}
      onInvite={onInvite}
      after={after}
    />
  );
}

/** The accounts and, where this deployment keeps them itself, the invites. */
function Views({ userBased, onOwnAccess, view, show }: { readonly userBased: boolean; readonly onOwnAccess: PageProps['onOwnAccess']; readonly view: AdminView; readonly show: (view: AdminView) => void }) {
  const [users, setUsers] = useState<number>();
  const [invites, setInvites] = useState<number>();
  const [teams, setTeams] = useState<number>();
  const counted = useCallback((accounts: number, open: number | undefined) => {
    setUsers(accounts);
    setInvites(open);
  }, []);
  const switched = useRef(false);
  const views: AdminViews = { view, show, users, invites, teams, invited: userBased, switched };
  // the invite dialog is held here, since the list it was opened from gives way to the pending one behind it
  const [inviting, setInviting] = useState(false);
  const made = useRef(false);
  const [list, setList] = useState(0);
  const [after, setAfter] = useState(0);
  const [done, setDone] = useState(0);
  useEffect(() => {
    if (done > 0) document.querySelector<HTMLElement>('.admin-tabs [aria-current="page"]')?.focus();
  }, [done]);
  const invite = () => {
    made.current = false;
    setInviting(true);
  };
  if (view === 'teams') return <Teams views={views} onTotal={setTeams} />;
  return (
    <>
      {view === 'invites' && userBased ? (
        <PendingInvites key={list} views={views} onOpen={setInvites} onInvite={invite} after={after} />
      ) : (
        <Directory onOwnAccess={onOwnAccess} views={views} onCounts={counted} onInvite={invite} after={after} />
      )}
      {inviting && userBased ? (
        <InviteUserDialog
          onCreated={() => {
            made.current = true;
            // a new list from its first page, where the new invite stands
            setList((count) => count + 1);
            show('invites');
          }}
          onClose={() => {
            setInviting(false);
            (made.current ? setDone : setAfter)((count) => count + 1);
          }}
        />
      ) : null}
    </>
  );
}

function headingLines(mode: 'none' | 'sso' | 'user_based', view: AdminView): { readonly description?: string; readonly tag?: string } {
  if (mode === 'none') return {};
  if (mode === 'user_based') return { description: PAGE_LINES.user_based, tag: USERS_COPY.userBased };
  return view === 'teams' ? { description: TEAMS_COPY.ssoPageLine, tag: TEAMS_COPY.ssoTag } : { description: PAGE_LINES.sso };
}

export function AdminUsers() {
  const { me, reloadMe, adminRefusal } = useShellData();
  const allowed = useAdministrationWhenProvided();
  // held here: a change of the caller's own access starts everything below again
  const [ownAccess, setOwnAccess] = useState<PageNotice>();
  // held here too: the page's line says what the view below it shows
  const [view, setView] = useState<AdminView>('users');
  if (adminRefusal !== undefined) return <FailureBox failure={adminRefusal} retry={{ name: RETRY_NAMES.users, run: reloadMe }} />;
  if (me.phase === 'loading' || me.phase === 'idle') return <p role="status">Loading</p>;
  if (!allowed || me.phase !== 'ready') return <NotFound hideSource />;
  // another person or another role reads the directory afresh and keeps nothing of the last one
  const version = JSON.stringify([me.data.principal.id, me.data.identityMode, me.data.principal.role, me.data.sources]);
  return (
    <div className="admin-users">
      <PageHeading title={USERS_COPY.title} source={null} focused {...headingLines(me.data.identityMode, view)} />
      {ownAccess === undefined ? null : <p role="status">{ownAccess === 'change-refused' ? ROLE_COPY.accessChanged : GRANTS_COPY[ownAccess]}</p>}
      <Views key={version} userBased={me.data.identityMode === 'user_based'} onOwnAccess={setOwnAccess} view={view} show={setView} />
    </div>
  );
}
