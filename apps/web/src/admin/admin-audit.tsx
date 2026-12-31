import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AUDIT_RESULTS, type AdminAuditEvent, type AdminAuditResponse } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import type { AdminAuditFilters } from '../api/client.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { NotFound } from '../shell/not-found.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, retainedFailure, useAdministrationWhenProvided, useShellData } from '../shell/shell-data.js';
import { ResultPill, resourceName } from './audit-event.js';
import { actionName, actionNote, rangeName, rangeRefusal, utcClock, utcDay } from './audit-labels.js';
import './admin-audit.css';

type Choices = AdminAuditResponse['choices'];
type Narrowing = Omit<AdminAuditFilters, 'cursor'>;

interface FilterProps {
  readonly narrowing: Narrowing;
  readonly narrow: (next: Narrowing) => void;
  readonly choices: Choices | undefined;
  readonly shown: { readonly from: string; readonly to: string } | undefined;
}

function Choice({ label, all, value, options, onChange }: { readonly label: string; readonly all: string; readonly value: string | undefined; readonly options: readonly (readonly [string, string])[]; readonly onChange: (value: string | undefined) => void }) {
  // a chosen value stays in the list even where the range no longer offers it, so the list shows what narrows the table
  const listed = value === undefined || options.some(([each]) => each === value) ? options : [...options, [value, value] as const];
  return (
    <label>
      <span>{label}</span>
      <select value={value ?? ''} onChange={(event) => onChange(event.target.value === '' ? undefined : event.target.value)}>
        <option value="">{all}</option>
        {listed.map(([each, name]) => <option key={each} value={each}>{name}</option>)}
      </select>
    </label>
  );
}

function DateRange({ shown, apply }: { readonly shown: FilterProps['shown']; readonly apply: (from: string, to: string) => void }) {
  const box = useRef<HTMLDetailsElement>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [refusal, setRefusal] = useState<string>();
  const close = () => {
    if (box.current === null) return;
    box.current.open = false;
    box.current.querySelector('summary')?.focus();
  };
  const opened = () => {
    if (box.current?.open !== true) return;
    setFrom(shown?.from ?? '');
    setTo(shown?.to ?? '');
    setRefusal(undefined);
  };
  const onKeyDown = (key: KeyboardEvent) => {
    if (key.key === 'Escape') close();
  };
  return (
    <div className="audit-range">
      <span>Date range (UTC)</span>
      <details ref={box} onToggle={opened} onKeyDown={onKeyDown}>
        <summary>{shown === undefined ? 'Today' : rangeName(shown.from, shown.to)}</summary>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            const refused = rangeRefusal(from, to);
            setRefusal(refused);
            if (refused !== undefined) return;
            close();
            apply(from, to);
          }}
        >
          <label><span>From</span><input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
          <label><span>To</span><input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
          {refusal === undefined ? null : <p role="alert">{refusal}</p>}
          <button type="submit" className="primary">Show events</button>
        </form>
      </details>
    </div>
  );
}

function Filters({ narrowing, narrow, choices, shown }: FilterProps) {
  const set = (part: Narrowing) => narrow(Object.fromEntries(Object.entries({ ...narrowing, ...part }).filter(([, value]) => value !== undefined)));
  return (
    <div className="audit-filters">
      <Choice label="User" all="All users" value={narrowing.actorId} options={choices?.actors.items.map(({ id, name }) => [id, name] as const) ?? []} onChange={(actorId) => set({ actorId })} />
      <Choice label="Action" all="All actions" value={narrowing.action} options={choices?.actions.items.map((action) => [action, actionName(action) === action ? action : `${actionName(action)} · ${action}`] as const) ?? []} onChange={(action) => set({ action })} />
      <DateRange shown={shown} apply={(from, to) => set({ from, to })} />
      <Choice label="Status" all="All statuses" value={narrowing.result} options={AUDIT_RESULTS.map((result) => [result, result] as const)} onChange={(result) => set({ result: AUDIT_RESULTS.find((each) => each === result) })} />
      {choices?.actors.complete === false ? <p>Not every user of this range is listed. Choose a shorter range to narrow it.</p> : null}
      {choices?.actions.complete === false ? <p>Not every action of this range is listed. Choose a shorter range to narrow it.</p> : null}
    </div>
  );
}

function EventsTable({ events }: { readonly events: readonly AdminAuditEvent[] }) {
  return (
    <table aria-label="Audit events">
      <thead>
        <tr>
          <th scope="col">Timestamp (UTC)</th>
          <th scope="col">User</th>
          <th scope="col">Action</th>
          <th scope="col">Investigation</th>
          <th scope="col">Source</th>
          <th scope="col">Resource</th>
          <th scope="col">Status</th>
        </tr>
      </thead>
      <tbody>
        {events.map((event) => {
          const note = actionNote(event);
          return (
            <tr key={event.id}>
              <td><time dateTime={event.at}>{utcDay(event.at)}<br />{utcClock(event.at)} UTC</time></td>
              <td>{event.actor.name}</td>
              <td>
                <span>{actionName(event.action)}</span>
                {note === undefined ? null : <span>{note}</span>}
              </td>
              <td className="audit-mono">{event.caseRef ?? '–'}</td>
              <td>{event.source?.name ?? '–'}</td>
              <td>{resourceName(event.resource)}</td>
              <td><ResultPill result={event.result} /></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

interface PageProps {
  readonly narrowing: Narrowing;
  readonly cursor: string | undefined;
  readonly previous: (() => void) | undefined;
  readonly advance: (cursor: string) => void;
  readonly restart: () => void;
  readonly narrow: (next: Narrowing) => void;
  readonly held: { choices?: Choices; shown?: { from: string; to: string } };
}

function EventsPage({ narrowing, cursor, previous, advance, restart, narrow, held }: PageProps) {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminAudit(cursor === undefined ? narrowing : { ...narrowing, cursor }, own), signal), [client, narrowing, cursor]);
  const { state, reload } = useRequest(load);
  const { refuseAdminRead, reloadMe } = useShellData();
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  if (answer !== undefined && failure === undefined) {
    held.choices = answer.choices;
    held.shown = { from: answer.from, to: answer.to };
  }
  useLayoutEffect(() => {
    if (failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED') refuseAdminRead?.(failure);
  }, [failure, refuseAdminRead]);
  const filters = <Filters narrowing={narrowing} narrow={narrow} choices={held.choices} shown={held.shown} />;
  // a page that could not be read or refreshed shows no rows: what was there may no longer be this person's to see
  if (failure !== undefined) {
    const changed = failure.code === 'CURSOR_INVALIDATED' || failure.code === 'CONFLICT';
    return (
      <>
        {filters}
        {changed ? (
          <>
            <p role="alert">The list changed or your access did. Start it again to see the current events.</p>
            <button type="button" className="secondary" onClick={() => { reloadMe(); restart(); }}>Start list again</button>
          </>
        ) : <FailureBox failure={failure} retry={{ name: 'Retry audit log', run: reload }} />}
      </>
    );
  }
  if (answer === undefined) return <>{filters}<p role="status">Loading events</p></>;
  const next = answer.nextCursor;
  const count = answer.items.length;
  return (
    <>
      {filters}
      <div className="audit-results">
        {state.phase === 'loading' ? <p role="status">Showing the last answer while refreshing</p> : null}
        {count === 0 ? <p>No events to show for this range and these filters.</p> : <EventsTable events={answer.items} />}
        <p className="audit-footer">{count} {count === 1 ? 'event' : 'events'} on this page{next === null ? '' : ' · more on the next page'} · {rangeName(answer.from, answer.to)} · All timestamps UTC</p>
        {previous === undefined ? null : <button type="button" className="secondary" onClick={previous}>Previous</button>}
        {next === null ? null : <button type="button" className="secondary" onClick={() => advance(next)}>Next</button>}
      </div>
    </>
  );
}

function Events() {
  const [narrowing, setNarrowing] = useState<Narrowing>({});
  const [pages, setPages] = useState<readonly string[]>([]);
  const [run, setRun] = useState(0);
  // the choices and days of the last answer, so the filters keep their lists while the next one is read
  const held = useRef<PageProps['held']>({});
  const cursor = pages.at(-1);
  const restart = () => {
    setPages([]);
    setRun((count) => count + 1);
  };
  return (
    <EventsPage
      key={JSON.stringify([run, narrowing, cursor ?? null])}
      narrowing={narrowing}
      cursor={cursor}
      previous={cursor === undefined ? undefined : () => setPages((held) => held.slice(0, -1))}
      advance={(next) => setPages((held) => [...held, next])}
      restart={restart}
      narrow={(next) => {
        setNarrowing(next);
        setPages([]);
      }}
      held={held.current}
    />
  );
}

export function AdminAudit() {
  const { me, reloadMe, adminRefusal } = useShellData();
  const allowed = useAdministrationWhenProvided();
  if (adminRefusal !== undefined) return <FailureBox failure={adminRefusal} retry={{ name: 'Retry audit log', run: reloadMe }} />;
  if (me.phase === 'loading' || me.phase === 'idle') return <p role="status">Loading</p>;
  if (!allowed || me.phase !== 'ready') return <NotFound hideSource />;
  const version = JSON.stringify([me.data.principal.id, me.data.identityMode, me.data.principal.localAccount, me.data.sources]);
  return (
    <>
      <PageHeading title="Audit log" source={null} focused description="Recorded events on the sources you can read." />
      <Events key={version} />
    </>
  );
}
