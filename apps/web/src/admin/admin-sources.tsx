import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ADMIN_SOURCES_LIMIT, type AdminSource } from '@neburyx/contracts';
import { useLocation, useNavigate } from 'react-router';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { limitSummary } from './limits.js';
import { currentTest, SourceInspector, TestTime } from './source-inspector.js';
import { NotFound } from '../shell/not-found.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, overviewSources, retainedFailure, useAdministrationWhenProvided, useShellData } from '../shell/shell-data.js';
import { COPY } from '../sources/copy.js';
import { useTestRun, useTestRuns } from '../sources/test-runs-context.js';
import { StatePill } from '../sources/state-pill.js';
import './admin-sources.css';

interface TableProps {
  readonly choice: string | undefined;
  readonly follow: ((cursor: string) => void) | undefined;
  readonly paged: boolean;
  readonly cursor: string | undefined;
  readonly previous: (() => void) | undefined;
  readonly advance: (cursor: string) => void;
}

function TestCells({ item }: { readonly item: AdminSource }) {
  const run = useTestRun(item.id);
  return (
    <>
      <td>{run.running ? 'Testing…' : <StatePill state={item.state} />}</td>
      <td><TestTime check={currentTest(item, run)} /></td>
    </>
  );
}

function Table({ cursor, previous, advance, paged, choice, follow }: TableProps) {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminSources(cursor, own), signal), [client, cursor]);
  const { state, reload } = useRequest(load);
  const tests = useTestRuns();
  useEffect(() => {
    let before = tests.getState();
    return tests.subscribe(() => {
      const after = tests.getState();
      for (const [id, run] of after) {
        if (before.get(id)?.running === true && !run.running && run.finishedState !== undefined) {
          reload();
          break;
        }
      }
      before = after;
    });
  }, [tests, reload]);
  const [active, select] = useState<string>();
  const focus = useRef<HTMLButtonElement>(null);
  const { me, reloadMe, reconcileAdminPage, refuseAdminRead } = useShellData();
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  useLayoutEffect(() => {
    if (failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED') refuseAdminRead?.(failure);
    else if (failure?.code === 'CURSOR_INVALIDATED') reconcileAdminPage?.([], true, true);
    else if (answer !== undefined && failure === undefined) reconcileAdminPage?.(answer.items.map(({ id }) => id), cursor === undefined, answer.nextCursor === null);
  }, [answer, cursor, failure, reconcileAdminPage, refuseAdminRead]);
  const continuation = answer?.nextCursor;
  const opening = failure === undefined && follow !== undefined && continuation != null &&
    choice !== undefined && answer?.items.length === ADMIN_SOURCES_LIMIT && answer.items.every(({ id }) => id < choice);
  const focusedPage = useRef(false);
  useEffect(() => {
    if (opening) follow(continuation);
    else if (state.phase === 'ready' && paged && !focusedPage.current) {
      focus.current?.focus();
      focusedPage.current = true;
    }
  }, [opening, continuation, follow, paged, state.phase]);
  if (failure !== undefined) {
    if (failure.code === 'CURSOR_INVALIDATED') {
      return (
        <>
          <p role="alert">Source access changed. Reload the list to see the current sources.</p>
          <button className="secondary" type="button" onClick={reloadMe}>Start list again</button>
        </>
      );
    }
    const recheck = answer === undefined || failure.code === 'ACCESS_DENIED' || failure.code === 'UNAUTHENTICATED';
    const prefix = answer === undefined ? undefined : 'Could not refresh source details.';
    return <FailureBox failure={failure} prefix={prefix} retry={{ name: RETRY_NAMES.sources, run: recheck ? reloadMe : reload }} />;
  }
  if (answer === undefined || opening) return <p role="status">{COPY.loadingSources}</p>;
  const grants = new Set(answeredData(me)?.sources.map(({ sourceId }) => sourceId));
  const rows = answer.items.filter(({ id }) => grants.has(id));
  if (rows.length === 0) return <p>No sources listed</p>;
  const wanted = active ?? choice;
  const selected = wanted === undefined ? rows[0] : rows.find(({ id }) => id === wanted);
  const next = answer.nextCursor;
  return (
    <>
    <section className="admin-source-list">
      {state.phase === 'loading' ? <p role="status">Showing the last answer while refreshing</p> : null}
      <table aria-label="Granted sources">
        <thead>
          <tr>
            <th scope="col">Source</th>
            <th scope="col">State</th>
            <th scope="col">Last test (UTC)</th>
            <th scope="col">Read identity</th>
            <th scope="col">Limits</th>
            <th scope="col">Users</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => (
            <tr key={item.id} className={selected === item ? 'selected-source' : undefined}>
              <th scope="row">
                <button type="button" className="admin-source-select" ref={(selected ?? rows[0]) === item ? focus : undefined} aria-controls={selected === undefined ? undefined : 'admin-source-details'} aria-pressed={selected === item} onClick={() => select(item.id)}>{item.alias}</button>
                {item.synthetic ? <span className="badge">Synthetic data</span> : null}
              </th>
              <TestCells item={item} />
              <td>{item.identity === null ? 'Unavailable' : 'Service principal'}</td>
              <td>{item.limits === null ? 'Unavailable' : limitSummary(item.limits)}</td>
              <td>{item.users ?? 'Unknown'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {previous === undefined ? null : <button type="button" className="secondary" onClick={previous}>Previous</button>}
      {next === null ? null : <button type="button" className="secondary" onClick={() => advance(next)}>Next</button>}
      <p>To add or change a source, edit neburyx.yaml and reload. Secrets are never shown here.</p>
    </section>
    {selected === undefined ? <p role="status">Select a source to see its details.</p> : <SourceInspector item={selected} />}
    </>
  );
}

function GrantedTable() {
  const { state: target } = useLocation();
  const navigate = useNavigate();
  const shell = useShellData();
  // A link may select only a granted item actually offered on Overview.
  // Bound the cursor walk by its position among this person's grants.
  const [choice, setChoice] = useState(() => {
    if (typeof target !== 'object' || target === null || !('sourceId' in target)) return;
    const id = overviewSources(shell)?.find((item) => item.id === target.sourceId)?.id;
    if (id === undefined) return;
    const before = answeredData(shell.me)?.sources.filter(({ sourceId }) => sourceId < id).length ?? 0;
    return { id, page: Math.floor(before / ADMIN_SOURCES_LIMIT) };
  });
  useEffect(() => {
    if (target !== null) void navigate('.', { replace: true, state: null });
  }, [target, navigate]);
  const [pages, setPages] = useState<readonly string[]>();
  const cursor = pages?.at(-1);
  const back = () => {
    setChoice(undefined);
    setPages((held) => held?.slice(0, -1));
  };
  const follow = useCallback((token: string) => setPages((held) => [...(held ?? []), token]), []);
  const next = (token: string) => {
    setChoice(undefined);
    follow(token);
  };
  return <Table key={cursor ?? ''} cursor={cursor} paged={pages !== undefined} previous={cursor === undefined ? undefined : back} advance={next}
    choice={choice?.id} follow={(pages?.length ?? 0) < (choice?.page ?? 0) ? follow : undefined} />;
}

export function AdminSources() {
  const { me, reloadMe, adminRefusal } = useShellData();
  const allowed = useAdministrationWhenProvided();
  if (adminRefusal !== undefined) return <FailureBox failure={adminRefusal} retry={{ name: RETRY_NAMES.sources, run: reloadMe }} />;
  if (me.phase === 'loading' || me.phase === 'idle') return <p role="status">Loading</p>;
  if (!allowed || me.phase !== 'ready') return <NotFound hideSource />;
  const version = JSON.stringify([me.data.principal.id, me.data.identityMode, me.data.principal.localAccount, me.data.sources]);
  return (
    <>
      <PageHeading title="Sources" source={null} focused description="Connections and access for the sources you can read." />
      <button className="secondary admin-source-refresh" type="button" onClick={reloadMe}>Refresh sources</button>
      {me.data.sources.length === 0 ? <p>No sources granted</p> : <GrantedTable key={version} />}
    </>
  );
}
