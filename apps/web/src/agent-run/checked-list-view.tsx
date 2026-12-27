import { useEffect, useState, type ComponentType } from 'react';
import { HeldNotice } from '../access/held-notice.js';
import type { Held } from '../access/gate.js';
import { useKept } from '../access/kept.js';
import { readKeptCheckedList } from '../access/kept-reads.js';
import { useClientState } from '../state/context.js';
import { createStore, useStoreSelector } from '../state/store.js';
import { AGENT_CHECK_STATES, type AgentCheckedListResponse, type SavedCheckedListResponse } from '@neburyx/contracts';
import { isServerFailure, type ApiClient, type ApiFailure } from '../api/client.js';
import { useRunSession, useRunSessionState } from './agent-context.js';
import { AgentAlert } from './banner.js';
import { AGENT_COPY, type LimitFigures } from './copy.js';
import {
  CHECKED_LIST_COPY,
  checkChipOf,
  checkNameOf,
  checkSentenceOf,
  flowWindowLineOf,
  checksCountText,
  partialBanner,
  planChangedBanner,
  SAVE_COPY,
  savedPlanChangedBanner,
  stateCountText,
} from './checked-list-copy.js';
import { SaveFoot, type SaveClient } from './checked-list-save.js';
import type { RunViewEntryProps } from './run-view-entries.js';
import { useQuiet } from '../waiting.js';

type Client = Pick<ApiClient, 'getAgentRunCheckedList'> & SaveClient;

/** Nothing is kept from a failed read. */
type Shown = { readonly kind: 'loading' } | { readonly kind: 'list'; readonly list: Held<AgentCheckedListResponse> } | { readonly kind: 'not-ended' } | { readonly kind: 'not-available' } | { readonly kind: 'error' };

/** A run that has not ended is its own answer; every way the list cannot be shown (an expired record, a closed investigation, another person's run) is one neutral "not found"; anything else could not be read. */
function shownOfFailure(failure: ApiFailure): Shown {
  if (!isServerFailure(failure)) return { kind: 'error' };
  if (failure.code === 'CONFLICT' && 'details' in failure && failure.details?.reason === 'run-not-ended') return { kind: 'not-ended' };
  if (failure.code === 'NOT_FOUND') return { kind: 'not-available' };
  return { kind: 'error' };
}

/** The limits of the run the panel follows, to name the one that ended a partial run with its figure; none where the panel holds no status of that run. */
function useLimitFigures(runId: string): LimitFigures | undefined {
  const session = useRunSession();
  const { stage } = useRunSessionState(session);
  const followed = stage.kind === 'following' && stage.runId === runId ? stage.status?.held : undefined;
  const status = useKept(useClientState(), followed, () => session?.reread()).content;
  if (status === undefined) return undefined;
  const { usage } = status;
  return { reads: usage.reads.limit, timeMs: usage.timeMs.limit, steps: usage.steps.limit, rows: usage.rows.limit };
}

/** Three grey cards while a list is read. */
function CheckedListSkeleton() {
  return (
    <ul className="checked-list-items" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <li key={index} className="checked-list-card checked-list-card-skeleton">
          <span className="skeleton-bar checked-list-skeleton-head" />
          <span className="skeleton-bar checked-list-skeleton-line" data-size="second" />
        </li>
      ))}
    </ul>
  );
}

/** A list as drawn: a saved one may come without a run state. */
type ListDrawn = SavedCheckedListResponse['list'];

function Counts({ list, saved }: { readonly list: ListDrawn; readonly saved: boolean }) {
  const states = saved ? AGENT_CHECK_STATES.filter((state) => (list.counts[state] ?? 0) > 0) : AGENT_CHECK_STATES;
  return (
    <div className="checked-list-counts">
      {saved ? null : <span className="checked-list-total">{checksCountText(list.items.length)}</span>}
      <ul className="checked-list-count-chips" aria-label={CHECKED_LIST_COPY.countsLabel}>
        {states.map((state) => {
          const count = list.counts[state] ?? 0;
          return (
            <li key={state} className={count === 0 ? 'checked-list-chip checked-list-chip-zero' : `checked-list-chip checked-list-chip-${state}`}>
              {stateCountText(state, count)}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

type Line = { readonly text: string; readonly tone: 'amber' | 'blue' };

/** The lines of a list: a run's as tinted banners, a saved list's as plain lines. */
function Banners({ lines, saved }: { readonly lines: readonly Line[]; readonly saved: boolean }) {
  return (
    <>
      {lines.map(({ text, tone }) => (
        <p key={text} className={saved ? 'checked-list-banner saved-list-line' : `checked-list-banner checked-list-banner-${tone}`}>
          {text}
        </p>
      ))}
    </>
  );
}

/** The lines above a list's counts, and below them the line of a saved list's changed plan. */
function linesOf(list: ListDrawn, limits: LimitFigures | undefined, saved: boolean): { readonly above: Line[]; readonly below: Line[] } {
  const above: Line[] = [];
  const below: Line[] = [];
  if (list.resultKind === 'partial' && list.limit !== undefined) above.push({ text: partialBanner(list.limit, limits), tone: 'amber' });
  if (list.source === 'audit') above.push({ text: CHECKED_LIST_COPY.fromAudit, tone: 'blue' });
  if (list.incomplete === true) above.push({ text: CHECKED_LIST_COPY.incomplete, tone: 'amber' });
  if (list.planChanged === true) (saved ? below : above).push({ text: saved ? savedPlanChangedBanner(list) : planChangedBanner(list), tone: 'blue' });
  else if (list.patternsChanged === true) above.push({ text: CHECKED_LIST_COPY.patternsChanged, tone: 'blue' });
  return { above, below };
}

/**
 * A checked list as the route answered it: its banners, its counts by state unless it was read from the audit (a saved list shows only the states it has, without the total, and its changed plan below them), its check cards in order, the
 * fixed line being the foot's. A saved list with no check says so in place of the counts and cards.
 */
export function CheckedListItems({ list, limits, saved = false }: { readonly list: ListDrawn; readonly limits: LimitFigures | undefined; readonly saved?: boolean }) {
  const fromAudit = list.source === 'audit';
  const { above, below } = linesOf(list, limits, saved);
  if (saved && list.items.length === 0)
    return (
      <>
        <Banners lines={[...above, ...below]} saved />
        <p className="checked-list-unavailable">{SAVE_COPY.noChecks}</p>
      </>
    );
  return (
    <>
      <Banners lines={above} saved={saved} />
      {fromAudit ? null : <Counts list={list} saved={saved} />}
      <Banners lines={below} saved={saved} />
      <ol className="checked-list-items" aria-label={CHECKED_LIST_COPY.listLabel}>
        {list.items.map((item) => {
          const sentence = checkSentenceOf(item, { fromAudit, incomplete: list.incomplete === true, planChanged: list.planChanged === true });
          const window = flowWindowLineOf(item, { fromAudit, planChanged: list.planChanged === true });
          return (
            <li key={item.checkId} className="checked-list-card">
              <div className="checked-list-card-head">
                <span className={`checked-list-chip checked-list-chip-${item.state}`}>{checkChipOf(item)}</span>
                <span className="checked-list-name">{checkNameOf(item)}</span>
              </div>
              {sentence === undefined ? null : <p className="checked-list-sentence">{sentence}</p>}
              {window === undefined ? null : <p className="checked-list-window">{window}</p>}
            </li>
          );
        })}
      </ol>
    </>
  );
}

/** What is announced once the read answers: how many checks, that the list is read from the audit, or the line that replaces the list; the alert of a failed read announces itself. */
function announcementOf(shown: Shown, list: AgentCheckedListResponse | undefined): string {
  switch (shown.kind) {
    case 'loading':
      return CHECKED_LIST_COPY.loading;
    case 'list':
      return list === undefined ? '' : list.source === 'audit' ? CHECKED_LIST_COPY.fromAudit : checksCountText(list.items.length);
    case 'not-ended':
      return CHECKED_LIST_COPY.notEnded;
    case 'not-available':
      return CHECKED_LIST_COPY.notAvailable;
    case 'error':
      return '';
    default: {
      const unreachable: never = shown;
      return unreachable;
    }
  }
}

/** The list the body shows now, for the foot; cleared while a read is under way, after a failed one and when the body goes. */
type ShownList = { readonly runId: string; readonly list: AgentCheckedListResponse } | undefined;

/** The Checked list tab: its body, one read of the route each time it is shown, under the viewer's masking now (Try again reads once more), and its Save footer. Every figure is the server's; nothing is kept between reads. */
export function createCheckedList(client: Client, now: () => Date = () => new Date()): { readonly body: ComponentType<RunViewEntryProps>; readonly foot: ComponentType<RunViewEntryProps> } {
  const current = createStore<ShownList>(undefined);
  function CheckedListFoot({ investigationId, runId, mask }: RunViewEntryProps) {
    const shown = useStoreSelector(current, (value) => (value?.runId === runId ? value.list : undefined));
    if (shown === undefined) return <p className="agent-note">{AGENT_COPY.nothingAdded}</p>;
    return <SaveFoot client={client} investigationId={investigationId} runId={runId} mask={mask} list={shown} now={now} />;
  }
  function CheckedListView({ investigationId, runId, mask }: RunViewEntryProps) {
    const [shown, setShown] = useState<Shown>({ kind: 'loading' });
    const [attempt, setAttempt] = useState(0);
    const limits = useLimitFigures(runId);
    const state = useClientState();
    useEffect(() => {
      const controller = new AbortController();
      setShown({ kind: 'loading' });
      void readKeptCheckedList(client, state.investigation.getState().sourceId, investigationId, runId, controller.signal).then((result) => {
        if (controller.signal.aborted) return;
        setShown(result.ok ? { kind: 'list', list: result.value } : shownOfFailure(result.failure));
      });
      return () => controller.abort();
    }, [investigationId, runId, mask, attempt]);
    const judged = useKept(state, shown.kind === 'list' ? shown.list : undefined, () => setAttempt((count) => count + 1));
    const list = judged.content;
    // the foot offers to save what the body draws, and nothing else
    useEffect(() => {
      current.setState(list === undefined ? undefined : { runId, list });
      return () => current.setState(undefined);
    }, [runId, list]);
    const quiet = useQuiet(judged.withheld === 'checking');
    const loading = shown.kind === 'loading' || (judged.withheld === 'checking' && !quiet);
    return (
      <div className="checked-list" aria-busy={shown.kind === 'loading'}>
        <p className="visually-hidden" role="status" aria-live="polite">
          {judged.withheld === undefined ? announcementOf(shown, list) : loading ? CHECKED_LIST_COPY.loading : ''}
        </p>
        {loading ? <CheckedListSkeleton /> : null}
        {judged.withheld === 'unchecked' ? <HeldNotice why="unchecked" onRetry={judged.retry} announced /> : null}
        {shown.kind === 'error' ? <AgentAlert tone="red" text={CHECKED_LIST_COPY.couldNotRead} action={{ label: AGENT_COPY.tryAgain, onPress: () => setAttempt((count) => count + 1) }} /> : null}
        {shown.kind === 'not-available' ? <p className="checked-list-unavailable">{CHECKED_LIST_COPY.notAvailable}</p> : null}
        {shown.kind === 'not-ended' ? <p className="checked-list-not-ended">{CHECKED_LIST_COPY.notEnded}</p> : null}
        {list === undefined ? null : <CheckedListItems list={list} limits={limits} />}
      </div>
    );
  }
  return { body: CheckedListView, foot: CheckedListFoot };
}
