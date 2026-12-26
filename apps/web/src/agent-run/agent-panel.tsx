import { useAccessKey } from '../access/held-access.js';
import { useRestricted } from '../access/use-recheck.js';
import { HeldNotice } from '../access/held-notice.js';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { AgentAlert } from './banner.js';
import { useAgentRunContext, useRunSession, useRunSessionState } from './agent-context.js';
import { AGENT_COPY, CANCELLING_CHIP, STATE_CHIPS } from './copy.js';
import { EndView } from './end-view.js';
import { AgentFoot } from './foot.js';
import { SearchMark } from './search-mark.js';
import { ReadyView } from './ready-view.js';
import { ENDED_STATES, type RunSessionState } from './run-session.js';
import { RunView } from './run-view.js';
import { SavedListPanel } from './saved-list-view.js';
import { useHeldRun } from './use-held-run.js';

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
  const entries = useStoreSelector(context?.entries.view ?? { getState: () => NO_ENTRIES, subscribe: () => () => undefined }, (view) => view);
  const feet = useStoreSelector(context?.entries.feet ?? { getState: () => NO_ENTRIES, subscribe: () => () => undefined }, (view) => view);
  const showingSaved = useShowingSaved();
  const state = useClientState();
  // what is drawn of a run or a list is mounted under the access it was read under
  const sourceId = useStoreSelector(state.investigation, (investigation) => investigation.sourceId);
  const access = useAccessKey(state, sourceId);
  // where a type is restricted, an ended run that is shown again is read again before it is drawn
  const restricted = useRestricted(state, sourceId);
  useLayoutEffect(() => {
    if (restricted) session?.reread();
  }, [session]);
  const { stage } = held;
  const ended = stage.kind === 'following' && stage.status !== undefined && ENDED_STATES.has(stage.status.state);
  useEffect(() => {
    if (ended && !showingSaved) session?.markSeen();
  }, [ended, session, showingSaved]);
  const heldRun = useHeldRun(state, session, sourceId, stage.kind === 'following' ? stage.status : undefined);
  if (showingSaved && context?.saved !== undefined) return <SavedListPanel key={access} binding={context.saved} />;
  if (session === undefined) return null;
  switch (stage.kind) {
    case 'ready':
      return <ReadyView session={session} plan={held.plan} starting={stage.starting} refusal={stage.refusal} />;
    case 'following':
      if (heldRun.withheld !== undefined)
        return (
          <>
            <div className="agent-body">{heldRun.withheld === 'checking' ? null : <HeldNotice why={heldRun.withheld} onRetry={heldRun.retry} announced />}</div>
            <AgentFoot />
          </>
        );
      return stage.status !== undefined && ENDED_STATES.has(stage.status.state) ? (
        <EndView key={`${stage.runId} ${access}`} session={session} status={stage.status} entries={entries} feet={feet} alreadyEnded={stage.alreadyEnded} leads={stage.leads} />
      ) : (
        <RunView session={session} status={stage.status} anchor={stage.anchor} failedPolls={stage.failedPolls} cancel={stage.cancel} plan={held.plan} continuation={stage.continuation} />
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
      <p className="visually-hidden" role="status" aria-live="polite">
        {announcementOf(held)}
      </p>
      <Body />
    </section>
  );
}
