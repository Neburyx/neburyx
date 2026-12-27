import { useRestricted } from '../access/held-access.js';
import { HeldNotice, HeldChecking } from '../access/held-notice.js';
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { AgentRunContinuationResponse, AgentRunStatusResponse } from '@neburyx/contracts';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { AgentAlert } from './banner.js';
import { useAgentRunContext, useRunSession, useRunSessionState } from './agent-context.js';
import { AGENT_COPY, CANCELLING_CHIP, STATE_CHIPS } from './copy.js';
import { EndView } from './end-view.js';
import { AgentFoot } from './foot.js';
import { SearchMark } from './search-mark.js';
import { ReadyView } from './ready-view.js';
import { ENDED_STATES, type ContinuationState, type DrawnContinuation, type DrawnLeads, type RunSession, type RunSessionState } from './run-session.js';
import { RunView } from './run-view.js';
import { SavedListPanel } from './saved-list-view.js';
import { useKept } from '../access/kept.js';

const NO_ENTRIES = new Map();

/** The words the live region says when the view changes: once per change of state, never per poll. */
function announcementOf(held: RunSessionState): string {
  const { stage } = held;
  switch (stage.kind) {
    case 'ready':
      return stage.starting ? AGENT_COPY.starting : '';
    case 'following':
      if (stage.status === undefined) return '';
      if (stage.cancel === 'pending' || stage.cancel === 'cancelling') return CANCELLING_CHIP;
      return STATE_CHIPS[stage.status.state];
    case 'session-ended':
      return AGENT_COPY.sessionEndedRunning;
    case 'gone':
      return AGENT_COPY.noLongerAvailable;
    default: {
      const unreachable: never = stage;
      return unreachable;
    }
  }
}

/** The header control that opened the panel, Look for me or the saved list's entry, to give the focus back to when the panel is closed from inside. */
function focusControl(showingSaved: boolean): void {
  document.querySelector<HTMLElement>(showingSaved ? '.header-saved-list' : '.header-agent')?.focus();
}

const NOT_SHOWING = { getState: () => false, subscribe: () => () => undefined };

/** Whether the panel shows the caller's saved list in place of the run. */
function useShowingSaved(): boolean {
  const context = useAgentRunContext();
  return useStoreSelector(context?.saved?.view ?? NOT_SHOWING, (showing) => showing);
}

function Body() {
  const context = useAgentRunContext();
  const session = useRunSession();
  const held = useRunSessionState(session);
  const showingSaved = useShowingSaved();
  if (showingSaved && context?.saved !== undefined) return <SavedListPanel binding={context.saved} />;
  // mounted afresh each time the run is shown, so what it holds of the run is judged again before it is drawn
  return <RunBody session={session} held={held} />;
}

interface Replies {
  readonly withheld: 'checking' | 'unchecked' | undefined;
  readonly retry: () => void;
  readonly status: AgentRunStatusResponse | undefined;
  readonly wait: AgentRunContinuationResponse | undefined;
  readonly leads: DrawnLeads | undefined;
}

/** What the run's replies hold is drawn only while it may be: one that may not be drawn takes the whole view, and what is announced of it, with it. */
function useReplies(session: RunSession | undefined, stage: RunSessionState['stage']): Replies {
  const state = useClientState();
  const following = stage.kind === 'following' ? stage : undefined;
  const readAgain = (): void => session?.reread();
  const leadsOfRun = following?.leads;
  const status = useKept(state, following?.status?.held, readAgain);
  const wait = useKept(state, following?.continuation?.description?.held, readAgain);
  const leads = useKept(state, leadsOfRun?.kind === 'shown' ? leadsOfRun.held : undefined, readAgain);
  const sourceId = useStoreSelector(state.investigation, (investigation) => investigation.sourceId);
  const restricted = useRestricted(state, sourceId);
  const all = [status, wait, leads];
  return {
    withheld: all.some((reply) => reply.withheld === 'unchecked') ? 'unchecked' : all.find((reply) => reply.withheld !== undefined)?.withheld,
    retry: () => {
      for (const reply of all) reply.retry();
    },
    status: status.content,
    wait: wait.content,
    leads: leadsOfRun?.kind !== 'shown' ? leadsOfRun : leads.content === undefined ? undefined : { kind: 'shown', moreNotShown: leads.content.moreNotShown, ...(restricted ? {} : { shown: leads.content.shown }) },
  };
}

/** The waiting step with its description as it may be drawn. */
function drawnContinuationOf(continuation: ContinuationState, description: AgentRunContinuationResponse | undefined): DrawnContinuation {
  const { description: _held, ...rest } = continuation;
  return description === undefined ? rest : { ...rest, description };
}

function RunBody({ session, held }: { readonly session: RunSession | undefined; readonly held: RunSessionState }) {
  const context = useAgentRunContext();
  const entries = useStoreSelector(context?.entries.view ?? { getState: () => NO_ENTRIES, subscribe: () => () => undefined }, (view) => view);
  const feet = useStoreSelector(context?.entries.feet ?? { getState: () => NO_ENTRIES, subscribe: () => () => undefined }, (view) => view);
  const state = useClientState();
  const sourceId = useStoreSelector(state.investigation, (investigation) => investigation.sourceId);
  // where a type is restricted, a run that is shown again is read again before it is drawn
  const restricted = useRestricted(state, sourceId);
  useLayoutEffect(() => {
    if (restricted) session?.reread();
  }, [session]);
  const { stage } = held;
  const ended = stage.kind === 'following' && stage.status !== undefined && ENDED_STATES.has(stage.status.state);
  useEffect(() => {
    if (ended) session?.markSeen();
  }, [ended, session]);
  const replies = useReplies(session, stage);
  return (
    <>
      <p className="visually-hidden" role="status" aria-live="polite">
        {replies.withheld === undefined ? announcementOf(held) : ''}
      </p>
      {runViewOf(session, held, replies, entries, feet)}
    </>
  );
}

function runViewOf(session: RunSession | undefined, held: RunSessionState, replies: Replies, entries: Parameters<typeof EndView>[0]['entries'], feet: Parameters<typeof EndView>[0]['feet']): ReactNode {
  const { stage } = held;
  if (session === undefined) return null;
  switch (stage.kind) {
    case 'ready':
      return <ReadyView session={session} plan={held.plan} starting={stage.starting} refusal={stage.refusal} />;
    case 'following':
      if (replies.withheld !== undefined)
        return (
          <>
            <div className="agent-body">{replies.withheld === 'checking' ? <HeldChecking /> : <HeldNotice why={replies.withheld} onRetry={replies.retry} announced />}</div>
            <AgentFoot />
          </>
        );
      return replies.status !== undefined && ENDED_STATES.has(replies.status.state) ? (
        <EndView key={stage.runId} session={session} status={replies.status} entries={entries} feet={feet} alreadyEnded={stage.alreadyEnded} leads={replies.leads} />
      ) : (
        <RunView session={session} status={replies.status} anchor={stage.anchor} failedPolls={stage.failedPolls} cancel={stage.cancel} plan={held.plan} continuation={stage.continuation === undefined ? undefined : drawnContinuationOf(stage.continuation, replies.wait)} />
      );
    case 'session-ended':
      return (
        <>
          <div className="agent-body">
            <AgentAlert tone="neutral" text={AGENT_COPY.sessionEndedRunning} />
          </div>
          <AgentFoot />
        </>
      );
    case 'gone':
      return (
        <>
          <div className="agent-body">
            <p className="agent-headline">{AGENT_COPY.noLongerAvailable}</p>
            <div className="agent-actions">
              <button type="button" className="primary" onClick={() => session.runAgain()}>
                {AGENT_COPY.runAgain}
              </button>
            </div>
          </div>
          <AgentFoot />
        </>
      );
    default: {
      const unreachable: never = stage;
      return unreachable;
    }
  }
}

/** The agent's run panel: the investigation it runs on, and the run's view below. Escape and × close it and never cancel a run. */
export function AgentPanel({ onClose }: { readonly onClose: () => void }) {
  const state = useClientState();
  const title = useStoreSelector(state.investigation, (held) => held.record?.title);
  const session = useRunSession();
  const held = useRunSessionState(session);
  const heading = useRef<HTMLHeadingElement>(null);
  const showingSaved = useShowingSaved();
  const view = showingSaved
    ? 'saved'
    : held.stage.kind === 'following'
      ? `following:${held.stage.status !== undefined && ENDED_STATES.has(held.stage.status.state) ? 'ended' : 'going'}`
      : held.stage.kind;
  useEffect(() => {
    // The control that had the focus (Start, Cancel, Run again) leaves with the view it was in; the focus then goes to the panel's heading, so Escape and the keyboard still reach the panel.
    const active = document.activeElement;
    if (active === null || active === document.body) heading.current?.focus();
  }, [view]);
  const close = (): void => {
    onClose();
    focusControl(showingSaved);
  };
  return (
    <section
      className="agent-panel"
      aria-label={AGENT_COPY.title}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        close();
      }}
    >
      <header className="agent-head">
        <SearchMark />
        <div className="agent-head-text">
          <h2 className="agent-title" ref={heading} tabIndex={-1}>
            {AGENT_COPY.title}
          </h2>
          {title === undefined ? null : <p className="agent-subtitle">{title}</p>}
        </div>
        <button type="button" className="agent-close" aria-label={AGENT_COPY.close} onClick={close}>
          ×
        </button>
      </header>
      <Body />
    </section>
  );
}
