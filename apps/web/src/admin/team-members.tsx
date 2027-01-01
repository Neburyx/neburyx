import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { AdminTeam, AdminTeamMember, DirectoryUser } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { answeredData, retainedFailure, useShellData } from '../shell/shell-data.js';
import { formatUtcUnzoned } from '../sources/health-facts.js';
import { ChangedElsewhere } from './changed-elsewhere.js';
import { SidePanel } from './side-panel.js';
import { sendTeamChange } from './team-change.js';
import { TEAMS_COPY } from './teams-copy.js';
import { roleName, statusName, USERS_COPY } from './users-copy.js';

const MATCHES_SHOWN = 10;
const CHANGE = TEAMS_COPY.change;

interface MemberProps {
  readonly person: AdminTeamMember;
  readonly sso: boolean;
  readonly busy: boolean;
  readonly onRemove: (person: AdminTeamMember) => void;
}

function Member({ person, sso, busy, onRemove }: MemberProps) {
  const [date, time] = person.syncedAt === null ? [] : formatUtcUnzoned(Date.parse(person.syncedAt)).split(', ');
  const called = person.signInName ?? person.email;
  return (
    <li>
      <div className="team-member-head">
        <p>{`${person.name} · ${roleName(person.role)}`}</p>
        {sso ? null : (
          <button type="button" className="admin-row-action" aria-label={CHANGE.removeName(person.name)} aria-disabled={busy} onClick={() => onRemove(person)}>
            {CHANGE.remove}
          </button>
        )}
      </div>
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

type Pool =
  | { readonly phase: 'loading' }
  | { readonly phase: 'failed'; readonly failure: ApiFailure }
  | { readonly phase: 'ready'; readonly accounts: readonly DirectoryUser[]; readonly members: ReadonlySet<string> };

/** Every account that could be added and every person already in the team: a page of either alone would give a wrong "no match". */
async function readPool(client: ApiClient, teamId: string, signal: AbortSignal): Promise<Pool> {
  const accounts: DirectoryUser[] = [];
  const members = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await boundedRead((own) => client.getAdminTeamMembers(teamId, cursor, own), signal);
    if (!page.ok) return { phase: 'failed', failure: page.failure };
    for (const person of page.value.items) members.add(person.id);
    cursor = page.value.nextCursor ?? undefined;
  } while (cursor !== undefined);
  do {
    const page = await boundedRead((own) => client.getAdminUsers(cursor, own), signal);
    if (!page.ok) return { phase: 'failed', failure: page.failure };
    accounts.push(...page.value.items.filter((user) => user.status === 'active' && !user.breakGlass));
    cursor = page.value.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return { phase: 'ready', accounts, members };
}

interface FinderProps {
  readonly typed: string;
  readonly onType: (typed: string) => void;
  readonly pool: Pool | undefined;
  readonly busy: boolean;
  readonly onUse: () => void;
  readonly onRetry: () => void;
  readonly onAdd: (user: DirectoryUser) => void;
  readonly input: { current: HTMLInputElement | null };
}

function Finder({ typed, onType, pool, busy, onUse, onRetry, onAdd, input }: FinderProps) {
  const [chosen, setChosen] = useState<string>();
  const id = useId();
  const wanted = typed.trim().toLocaleLowerCase();
  const matches = pool?.phase !== 'ready' || wanted === '' ? [] : pool.accounts.filter((user) => !pool.members.has(user.id) && [user.name, user.signInName, user.email].some((text) => text?.toLocaleLowerCase().includes(wanted) === true));
  const shown = matches.slice(0, MATCHES_SHOWN);
  // only a person who is on show can be added: a choice the search has moved past is no choice
  const picked = shown.find((user) => user.id === chosen);
  const results = () => {
    if (wanted === '') return null;
    if (pool === undefined || pool.phase === 'loading') return <p role="status">{CHANGE.searching}</p>;
    if (pool.phase === 'failed') return <FailureBox failure={pool.failure} retry={{ name: RETRY_NAMES.teamMembers, run: onRetry }} />;
    if (matches.length === 0) return <p role="status">{CHANGE.noMatch}</p>;
    return (
      <>
        <ul>
          {shown.map((user) => (
            <li key={user.id}>
              <button type="button" className="team-match" aria-pressed={user.id === picked?.id} onClick={() => setChosen(user.id)}>
                <span>{`${user.name} · ${roleName(user.role)}`}</span>
                <span className="admin-user-line">{user.signInName ?? user.email}</span>
              </button>
            </li>
          ))}
        </ul>
        {matches.length > MATCHES_SHOWN ? <p role="status">{CHANGE.more(MATCHES_SHOWN, matches.length)}</p> : null}
      </>
    );
  };
  return (
    <div className="team-finder">
      <div className="view-field">
        <label htmlFor={id}>{CHANGE.search}</label>
        <input
          id={id}
          ref={input}
          type="text"
          autoComplete="off"
          placeholder={CHANGE.searchHint}
          value={typed}
          onChange={(event) => {
            onUse();
            onType(event.target.value);
          }}
        />
      </div>
      {results()}
      <button
        type="button"
        className="secondary team-add"
        disabled={picked === undefined}
        aria-disabled={busy}
        onClick={() => {
          if (picked !== undefined) onAdd(picked);
        }}
      >
        {CHANGE.add}
      </button>
    </div>
  );
}

interface Props {
  readonly team: AdminTeam;
  /** A change was stored, or may have been: the list's counts are read again. */
  readonly onChanged: () => void;
  readonly onClose: () => void;
  /** The team is no longer one the list can open. */
  readonly onGone: () => void;
  /** The answer of a change that came back after the panel was closed: the page is left to say it. */
  readonly onLate: (outcome: 'saved' | 'not-saved' | 'unknown') => void;
}

/** The people in one team, beside the list. Nothing of them is held once the panel closes or the read is refused. */
export function TeamMembers({ team, onClose, onGone, onChanged, onLate }: Props) {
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
  const [wanted, setWanted] = useState(false);
  const [round, setRound] = useState(0);
  const [pool, setPool] = useState<Pool>();
  const reading = useRef(false);
  useLayoutEffect(() => {
    reading.current = pool?.phase === 'loading';
  }, [pool]);
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);
  useEffect(() => {
    if (!wanted) return;
    const stop = new AbortController();
    setPool({ phase: 'loading' });
    void readPool(client, team.id, stop.signal).then((read) => {
      if (stop.signal.aborted) return;
      if (read.phase === 'failed' && (read.failure.code === 'ACCESS_DENIED' || read.failure.code === 'UNAUTHENTICATED')) refuseAdminRead?.(read.failure);
      setPool(read);
    });
    return () => stop.abort();
  }, [wanted, round, client, team.id, refuseAdminRead]);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ readonly kind: 'done'; readonly text: string } | { readonly kind: 'refused'; readonly text: string } | { readonly kind: 'elsewhere' } | { readonly kind: 'unknown' }>();
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState('');
  const readAgain = () => {
    reload();
    onChanged();
    setRound((held) => held + 1);
  };
  const change = async (person: { readonly id: string; readonly name: string }, verb: 'add' | 'remove') => {
    // a press from a page that is being read again would name an old version
    if (busy || answer === undefined || state.phase === 'loading') return;
    const { version } = answer;
    const searched = typed;
    setBusy(true);
    setSaid(undefined);
    const outcome = await sendTeamChange((signal) =>
      verb === 'add' ? client.postAdminTeamMember(team.id, { userId: person.id, expectedVersion: version }, signal) : client.deleteAdminTeamMember(team.id, person.id, version, signal),
    );
    setBusy(false);
    if (outcome.kind === 'no-access') return refuseAdminRead?.(outcome.failure);
    if (outcome.kind === 'access-changed') {
      if (!closed.current) onClose();
      return reloadMe();
    }
    if (closed.current) return onLate(outcome.kind === 'saved' || outcome.kind === 'unknown' ? outcome.kind : 'not-saved');
    if (outcome.kind === 'elsewhere') return setSaid({ kind: 'elsewhere' });
    if (outcome.kind === 'refused') return setSaid({ kind: 'refused', text: outcome.text });
    if (outcome.kind === 'gone') return onGone();
    input.current?.focus();
    if (outcome.kind === 'unknown') {
      setSaid({ kind: 'unknown' });
      return readAgain();
    }
    setSaid({ kind: 'done', text: verb === 'add' ? CHANGE.added(person.name) : CHANGE.removed(person.name) });
    // the person added is no longer one to search for; a name typed since the press stays
    if (verb === 'add') setTyped((held) => (held === searched ? '' : held));
    setPool((held) => {
      if (held?.phase !== 'ready') return held;
      const members = new Set(held.members);
      if (verb === 'add') members.add(person.id);
      else members.delete(person.id);
      return { ...held, members };
    });
    // a search still being read may have read the members before this change
    if (reading.current) setRound((held) => held + 1);
    reload();
    onChanged();
  };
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
        {answer.total.value === 0 ? <p>{TEAMS_COPY.members.none}</p> : <ul>{answer.items.map((person) => <Member key={person.id} person={person} sso={answer.mode === 'sso'} busy={busy} onRemove={(who) => void change(who, 'remove')} />)}</ul>}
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
      {said === undefined ? null : said.kind === 'elsewhere' ? (
        <ChangedElsewhere
          className="admin-role-elsewhere"
          text={TEAMS_COPY.manage.elsewhere}
          onReload={() => {
            setSaid(undefined);
            readAgain();
            input.current?.focus();
          }}
        />
      ) : said.kind === 'unknown' ? (
        // what is stored is only on show once the members have been read again
        <p role="alert">{state.phase === 'ready' && failure === undefined ? CHANGE.unknown : CHANGE.unsure}</p>
      ) : (
        <p role={said.kind === 'done' ? 'status' : 'alert'}>{said.text}</p>
      )}
      {body()}
      {answer?.mode === 'user_based' && failure === undefined ? (
        <>
          <Finder typed={typed} onType={setTyped} pool={pool} busy={busy} input={input} onUse={() => setWanted(true)} onRetry={() => setRound((held) => held + 1)} onAdd={(user) => void change(user, 'add')} />
          <p className="admin-user-line team-saved">{CHANGE.saved}</p>
        </>
      ) : null}
    </SidePanel>
  );
}
