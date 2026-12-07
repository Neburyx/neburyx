import { useEffect, useState, type ComponentType } from 'react';
import { createStore, useStoreSelector } from '../state/store.js';
import { AGENT_CHECK_STATES, type AgentCheckedListResponse } from '@neburyx/contracts';
import { isServerFailure, type ApiClient, type ApiFailure } from '../api/client.js';
import { useRunSession, useRunSessionState } from './agent-context.js';
import { AgentAlert } from './banner.js';
import { AGENT_COPY, type LimitFigures } from './copy.js';
import {
  CHECKED_LIST_COPY,
  checkChipOf,
  checkNameOf,
  checkSentenceOf,
  checksCountText,
  partialBanner,
  planChangedBanner,
  planIdOf,
  runIdOf,
  stateCountText,
} from './checked-list-copy.js';
import type { RunViewEntryProps } from './run-view-entries.js';

type Client = Pick<ApiClient, 'getAgentRunCheckedList'>;

/** Nothing is kept from a failed read. */
type Shown = { readonly kind: 'loading' } | { readonly kind: 'list'; readonly list: AgentCheckedListResponse } | { readonly kind: 'not-ended' } | { readonly kind: 'not-available' } | { readonly kind: 'error' };

/** A run that has not ended is its own answer; every way the list cannot be shown (an expired record, a closed investigation, another person's run) is one neutral "not found"; anything else could not be read. */
function shownOfFailure(failure: ApiFailure): Shown {
  if (!isServerFailure(failure)) return { kind: 'error' };
  if (failure.code === 'CONFLICT' && 'details' in failure && failure.details?.reason === 'run-not-ended') return { kind: 'not-ended' };
  if (failure.code === 'NOT_FOUND') return { kind: 'not-available' };
  return { kind: 'error' };
}

/** The limits of the run the panel follows, to name the one that ended a partial run with its figure; none where the panel holds no status of that run. */
function useLimitFigures(runId: string): LimitFigures | undefined {
  const { stage } = useRunSessionState(useRunSession());
  if (stage.kind !== 'following' || stage.runId !== runId || stage.status === undefined) return undefined;
  const { usage } = stage.status;
  return { reads: usage.reads.limit, timeMs: usage.timeMs.limit, steps: usage.steps.limit, rows: usage.rows.limit };
}

function Skeleton() {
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

function Counts({ list }: { readonly list: AgentCheckedListResponse }) {
  return (
    <div className="checked-list-counts">
      <span className="checked-list-total">{checksCountText(list.items.length)}</span>
      <ul className="checked-list-count-chips" aria-label={CHECKED_LIST_COPY.countsLabel}>
        {AGENT_CHECK_STATES.map((state) => {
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

function Banners({ list, limits }: { readonly list: AgentCheckedListResponse; readonly limits: LimitFigures | undefined }) {
  const lines: Array<{ readonly text: string; readonly tone: 'amber' | 'blue' }> = [];
  if (list.resultKind === 'partial' && list.limit !== undefined) lines.push({ text: partialBanner(list.limit, limits), tone: 'amber' });
  if (list.source === 'audit') lines.push({ text: CHECKED_LIST_COPY.fromAudit, tone: 'blue' });
  if (list.incomplete === true) lines.push({ text: CHECKED_LIST_COPY.incomplete, tone: 'amber' });
  if (list.planChanged === true) lines.push({ text: planChangedBanner(list), tone: 'blue' });
  else if (list.patternsChanged === true) lines.push({ text: CHECKED_LIST_COPY.patternsChanged, tone: 'blue' });
  return (
    <>
      {lines.map(({ text, tone }) => (
        <p key={text} className={`checked-list-banner checked-list-banner-${tone}`}>
          {text}
        </p>
      ))}
    </>
  );
}

function List({ list, limits }: { readonly list: AgentCheckedListResponse; readonly limits: LimitFigures | undefined }) {
  const fromAudit = list.source === 'audit';
  return (
    <>
      <Banners list={list} limits={limits} />
      {fromAudit ? null : <Counts list={list} />}
      <ol className="checked-list-items" aria-label={CHECKED_LIST_COPY.listLabel}>
        {list.items.map((item) => {
          const sentence = checkSentenceOf(item, { fromAudit, incomplete: list.incomplete === true, planChanged: list.planChanged === true });
          return (
            <li key={item.checkId} className="checked-list-card">
              <div className="checked-list-card-head">
                <span className={`checked-list-chip checked-list-chip-${item.state}`}>{checkChipOf(item)}</span>
                <span className="checked-list-name">{checkNameOf(item)}</span>
              </div>
              {sentence === undefined ? null : <p className="checked-list-sentence">{sentence}</p>}
            </li>
          );
        })}
      </ol>
    </>
  );
}

/** What is announced once the read answers: how many checks, that the list is read from the audit, or the line that replaces the list; the alert of a failed read announces itself. */
function announcementOf(shown: Shown): string {
  switch (shown.kind) {
    case 'loading':
      return CHECKED_LIST_COPY.loading;
    case 'list':
      return shown.list.source === 'audit' ? CHECKED_LIST_COPY.fromAudit : checksCountText(shown.list.items.length);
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

/** The Checked list tab: its body, one read of the route each time it is shown, under the viewer's masking now (Try again reads once more), and its note in the panel's foot. Every figure is the server's; nothing is kept between reads. */
export function createCheckedList(client: Client): { readonly body: ComponentType<RunViewEntryProps>; readonly foot: ComponentType<RunViewEntryProps> } {
  const current = createStore<ShownList>(undefined);
  function CheckedListFoot({ runId }: RunViewEntryProps) {
    const shown = useStoreSelector(current, (value) => (value?.runId === runId ? value.list : undefined));
    if (shown === undefined) return <p className="agent-note">{AGENT_COPY.nothingAdded}</p>;
    return (
      <div className="checked-list-foot">
        <p>{CHECKED_LIST_COPY.fixedLine}</p>
        <p>
          Built from the record of run <span className="checked-list-id">{runIdOf(shown.runId)}</span>, plan <span className="checked-list-id">{planIdOf(shown.planVersion)}</span>. Not saved.
        </p>
      </div>
    );
  }
  function CheckedListView({ investigationId, runId, mask }: RunViewEntryProps) {
    const [shown, setShown] = useState<Shown>({ kind: 'loading' });
    const [attempt, setAttempt] = useState(0);
    const limits = useLimitFigures(runId);
    useEffect(() => {
      const controller = new AbortController();
      setShown({ kind: 'loading' });
      current.setState(undefined);
      void client.getAgentRunCheckedList(investigationId, runId, controller.signal).then((result) => {
        if (controller.signal.aborted) return;
        setShown(result.ok ? { kind: 'list', list: result.value } : shownOfFailure(result.failure));
        current.setState(result.ok ? { runId, list: result.value } : undefined);
      });
      return () => {
        controller.abort();
        current.setState(undefined);
      };
    }, [investigationId, runId, mask, attempt]);
    return (
      <div className="checked-list" aria-busy={shown.kind === 'loading'}>
        <p className="visually-hidden" role="status" aria-live="polite">
          {announcementOf(shown)}
        </p>
        {shown.kind === 'loading' ? <Skeleton /> : null}
        {shown.kind === 'error' ? <AgentAlert tone="red" text={CHECKED_LIST_COPY.couldNotRead} action={{ label: AGENT_COPY.tryAgain, onPress: () => setAttempt((count) => count + 1) }} /> : null}
        {shown.kind === 'not-available' ? <p className="checked-list-unavailable">{CHECKED_LIST_COPY.notAvailable}</p> : null}
        {shown.kind === 'not-ended' ? <p className="checked-list-not-ended">{CHECKED_LIST_COPY.notEnded}</p> : null}
        {shown.kind === 'list' ? <List list={shown.list} limits={limits} /> : null}
      </div>
    );
  }
  return { body: CheckedListView, foot: CheckedListFoot };
}
