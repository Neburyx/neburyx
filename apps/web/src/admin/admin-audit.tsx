import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { AUDIT_RESULTS, type AdminAuditEvent, type AdminAuditResponse } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import type { AdminAuditFilters } from '../api/client.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { NotFound } from '../shell/not-found.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, retainedFailure, useAdministrationWhenProvided, useShellData } from '../shell/shell-data.js';
import { AuditEventPanel, ResultPill, resourceName } from './audit-event.js';
import { narrowingOfAddress } from './audit-address.js';
import { AuditExport } from './audit-export.js';
import { actionChoiceName, actionName, actionNote, rangeName, rangeRefusal, utcClock, utcDay } from './audit-labels.js';
import './admin-audit.css';

type Choices = AdminAuditResponse['choices'];
type Narrowing = Omit<AdminAuditFilters, 'cursor'>;

interface FilterProps {
  readonly narrowing: Narrowing;
  readonly narrow: (next: Narrowing) => void;
  readonly choices: Choices | undefined;
  readonly shown: { readonly from: string; readonly to: string } | undefined;
}

function Choice({ label, all, value, options, onChange, unlisted = value }: { readonly unlisted?: string | undefined; readonly label: string; readonly all: string; readonly value: string | undefined; readonly options: readonly (readonly [string, string])[]; readonly onChange: (value: string | undefined) => void }) {
  // a chosen value stays in the list even where the range no longer offers it, so the list shows what narrows the table
  const listed = value === undefined || options.some(([each]) => each === value) ? options : [...options, [value, unlisted ?? value] as const];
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
  // the days typed since the picker was opened; a day not typed is the one shown, so no late event can overwrite a typed one
  const [typed, setTyped] = useState<{ readonly from?: string; readonly to?: string }>({});
  const from = typed.from ?? shown?.from ?? '';
  const to = typed.to ?? shown?.to ?? '';
  const [refusal, setRefusal] = useState<string>();
  const close = () => {
    if (box.current === null) return;
    box.current.open = false;
    box.current.querySelector('summary')?.focus();
  };
  const closed = () => {
    if (box.current?.open !== false) return;
    setTyped({});
    setRefusal(undefined);
  };
  const onKeyDown = (key: KeyboardEvent) => {
    if (key.key === 'Escape') close();
  };
  return (
    <div className="audit-range">
      <span>Date range (UTC)</span>
      <details ref={box} onToggle={closed} onKeyDown={onKeyDown}>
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
          <label><span>From</span><input type="date" value={from} onChange={(event) => setTyped({ ...typed, from: event.target.value })} /></label>
          <label><span>To</span><input type="date" value={to} onChange={(event) => setTyped({ ...typed, to: event.target.value })} /></label>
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
      <Choice label="User" all="All users" unlisted="Chosen user" value={narrowing.actorId} options={choices?.actors.items.map(({ id, name }) => [id, name] as const) ?? []} onChange={(actorId) => set({ actorId })} />
      <Choice label="Action" all="All actions" value={narrowing.action} options={choices?.actions.items.map((action) => [action, actionChoiceName(action)] as const) ?? []} onChange={(action) => set({ action })} />
      <DateRange shown={shown} apply={(from, to) => set({ from, to })} />
      <Choice label="Status" all="All statuses" value={narrowing.result} options={AUDIT_RESULTS.map((result) => [result, result] as const)} onChange={(result) => set({ result: AUDIT_RESULTS.find((each) => each === result) })} />
      {choices?.actors.complete === false ? <p>Not every user of this range is listed. Choose a shorter range to narrow it.</p> : null}
      {choices?.actions.complete === false ? <p>Not every action of this range is listed. Choose a shorter range to narrow it.</p> : null}
    </div>
  );
}

/** A code may break after its dots and underscores where the column is narrow. */
const breakable = (text: string) => text.split(/(?<=[._])/).flatMap((part, index) => (index === 0 ? [part] : [<wbr key={index} />, part]));

function EventsTable({ events, open, onOpen }: { readonly events: readonly AdminAuditEvent[]; readonly open: string | undefined; readonly onOpen: (event: AdminAuditEvent, from: HTMLButtonElement) => void }) {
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
            <tr key={event.id} className={open === event.id ? 'audit-selected' : undefined} onClick={(click) => {
              const button = click.currentTarget.querySelector('button');
              if (button !== null) onOpen(event, button);
            }}>
              <td><time dateTime={event.at}>{utcDay(event.at)}<br />{utcClock(event.at)} UTC</time></td>
              <td>{event.actor.name}</td>
              <td>
                <button type="button" aria-pressed={open === event.id}>{breakable(actionName(event.action))}</button>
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

/** A page after the first: its cursor, and the days it was given for, which are asked again so that a change of day does not end the list. */
interface Continuation {
  readonly cursor: string;
  readonly from: string;
  readonly to: string;
}

/** The choices and days of the last answer, which the filters keep while the next one is read. */
interface Held {
  readonly choices?: Choices | undefined;
  readonly shown?: FilterProps['shown'];
}

interface PageProps {
  readonly narrowing: Narrowing;
  readonly page: Continuation | undefined;
  readonly previous: (() => void) | undefined;
  readonly advance: (next: Continuation) => void;
  readonly restart: () => void;
  readonly hold: (held: (before: Held) => Held) => void;
  /** Whether this page was reached by paging, so that the list takes the focus its button had. */
  readonly paged: boolean;
}

function EventsPage({ narrowing, page, previous, advance, restart, hold, paged }: PageProps) {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminAudit(page === undefined ? narrowing : { ...narrowing, ...page }, own), signal), [client, narrowing, page]);
  const { state, reload } = useRequest(load);
  const { refuseAdminRead, reloadMe } = useShellData();
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  const [open, setOpen] = useState<AdminAuditEvent>();
  const opener = useRef<HTMLButtonElement>(null);
  const changed = failure?.code === 'CURSOR_INVALIDATED' || failure?.code === 'CONFLICT';
  useLayoutEffect(() => {
    // people and actions of what may no longer be this person's to see go with the rows
    if (changed) hold((before) => ({ shown: before.shown }));
    else if (answer !== undefined && failure === undefined) hold(() => ({ choices: answer.choices, shown: { from: answer.from, to: answer.to } }));
  }, [answer, changed, failure, hold]);
  const list = useRef<HTMLDivElement>(null);
  const read = answer !== undefined;
  useEffect(() => {
    if (paged && read) list.current?.focus();
  }, [paged, read]);
  useLayoutEffect(() => {
    if (failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED') refuseAdminRead?.(failure);
  }, [failure, refuseAdminRead]);
  const close = () => {
    setOpen(undefined);
    opener.current?.focus();
  };
  // a page that could not be read or refreshed shows no rows: what was there may no longer be this person's to see
  if (failure !== undefined) {
    return (
      <>
        {changed ? (
          <>
            <p role="alert">The list changed or your access did. Start it again to see the current events.</p>
            <button type="button" className="secondary" onClick={() => { reloadMe(); restart(); }}>Start list again</button>
          </>
        ) : <FailureBox failure={failure} retry={{ name: 'Retry audit log', run: reload }} />}
      </>
    );
  }
  if (answer === undefined) return <p role="status">Loading events</p>;
  const next = answer.nextCursor;
  const count = answer.items.length;
  return (
    <>
      <div ref={list} tabIndex={-1} className={open === undefined ? 'audit-results' : 'audit-results audit-with-panel'}>
        {state.phase === 'loading' ? <p role="status">Showing the last answer while refreshing</p> : null}
        {count === 0 ? <p>No events to show for this range and these filters.</p> : <EventsTable events={answer.items} open={open?.id} onOpen={(event, from) => { opener.current = from; setOpen(event); }} />}
        <p className="audit-footer">{count} {count === 1 ? 'event' : 'events'} on this page{next === null ? '' : ' · more on the next page'} · {rangeName(answer.from, answer.to)} · All timestamps UTC</p>
        {previous === undefined ? null : <button type="button" className="secondary" onClick={previous}>Previous</button>}
        {next === null ? null : <button type="button" className="secondary" onClick={() => advance({ cursor: next, from: answer.from, to: answer.to })}>Next</button>}
      </div>
      {open === undefined ? null : <AuditEventPanel event={open} onClose={close} />}
    </>
  );
}

function Events({ heading, asked }: { readonly heading: ReactNode; readonly asked: string }) {
  const [narrowing, setNarrowing] = useState<Narrowing>(() => narrowingOfAddress(asked));
  const [pages, setPages] = useState<readonly Continuation[]>([]);
  const [run, setRun] = useState(0);
  const [paged, setPaged] = useState(false);
  const [held, setHeld] = useState<Held>({});
  const page = pages.at(-1);
  const restart = () => {
    setPages([]);
    setRun((count) => count + 1);
  };
  const narrow = (next: Narrowing) => {
    setNarrowing(next);
    setPages([]);
    setPaged(false);
  };
  return (
    <>
      <AuditExport heading={heading} narrowing={narrowing} shown={held.shown} />
      <Filters narrowing={narrowing} narrow={narrow} choices={held.choices} shown={held.shown} />
      <EventsPage
        key={JSON.stringify([run, narrowing, page?.cursor ?? null])}
        narrowing={narrowing}
        page={page}
        previous={page === undefined ? undefined : () => {
          setPages((before) => before.slice(0, -1));
          setPaged(true);
        }}
        advance={(next) => {
          setPages((before) => [...before, next]);
          setPaged(true);
        }}
        restart={restart}
        hold={setHeld}
        paged={paged}
      />
      <p className="audit-export-note">Audit exports contain event metadata only.</p>
    </>
  );
}

export function AdminAudit() {
  const { me, reloadMe, adminRefusal } = useShellData();
  const allowed = useAdministrationWhenProvided();
  const { search } = useLocation();
  if (adminRefusal !== undefined) return <FailureBox failure={adminRefusal} retry={{ name: 'Retry audit log', run: reloadMe }} />;
  if (me.phase === 'loading' || me.phase === 'idle') return <p role="status">Loading</p>;
  if (!allowed || me.phase !== 'ready') return <NotFound hideSource />;
  const version = JSON.stringify([me.data.principal.id, me.data.identityMode, me.data.principal.localAccount, me.data.sources]);
  const heading = <PageHeading title="Audit log" source={null} focused description="Recorded events on the sources you can read. Where a source has something hidden from you, some refused and denied requests are not listed." />;
  return <Events key={`${version}${search}`} heading={heading} asked={search} />;
}
