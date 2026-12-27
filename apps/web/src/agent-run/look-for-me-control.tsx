import { useId } from 'react';
import { ROLE_REASON } from '../ai/copy.js';
import { useAgentAvailabilityWhenProvided } from '../shell/shell-data.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { useAgentRunContext, useRunSession, useRunSessionState } from './agent-context.js';
import { SAVE_COPY } from './checked-list-copy.js';
import { AGENT_COPY } from './copy.js';
import { OversightLocked, useOversightShown } from '../workspace/oversight-lock.js';
import { SearchMark } from './search-mark.js';
import { ENDED_STATES, type RunSession, type RunSessionState } from './run-session.js';
import { useKept } from '../access/kept.js';
import type { ClientState } from '../state/client-state.js';

/** What the closed panel's button says of the run: going, waiting for the person, or ended and not yet looked at. */
type HeaderMark = 'none' | 'running' | 'waiting' | 'ended';

function headerMarkOf(held: RunSessionState, open: boolean): HeaderMark {
  if (open) return 'none';
  const { stage } = held;
  if (stage.kind !== 'following') return 'none';
  const state = stage.status?.state;
  if (state === 'waiting') return 'waiting';
  if (state === undefined || state === 'running') return 'running';
  return ENDED_STATES.has(state) && held.endUnseen ? 'ended' : 'none';
}

const MARK_WORDS: { readonly [M in Exclude<HeaderMark, 'none'>]: string } = { running: 'A run is going.', waiting: 'The run is waiting for you.', ended: 'The run ended. Open the panel to see how.' };

function Mark({ mark }: { readonly mark: Exclude<HeaderMark, 'none'> }) {
  return (
    <span className={`agent-mark agent-mark-${mark}`} aria-hidden="true">
      {mark === 'waiting' ? (
        <svg viewBox="0 0 10 10">
          <rect x="2" y="2" width="2" height="6" />
          <rect x="6" y="2" width="2" height="6" />
        </svg>
      ) : (
        <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="5" cy="5" r="3.5" />
          {mark === 'ended' ? <circle cx="5" cy="5" r="1.2" fill="currentColor" stroke="none" /> : null}
        </svg>
      )}
    </span>
  );
}

const NO_PRESENTATION = { getState: () => ({ agentOpen: false }), subscribe: () => () => undefined };

/** Whether the run panel is open; a page without client state has none. */
function useAgentOpen(): boolean {
  const state = useClientStateWhenProvided();
  return useStoreSelector(state?.presentation.view ?? NO_PRESENTATION, (view) => view.agentOpen);
}

const NO_INVESTIGATION = { getState: () => null, subscribe: () => () => undefined };
const NOT_SHOWING = { getState: () => false, subscribe: () => () => undefined };

/** The header's "Look for me" button: shown only where the server says the agent is available; greyed with the reason for a person whose role may not use AI features, and on a read-only investigation, where no run can start; it opens or closes the run panel (or turns it from the saved list to the run) and, while the panel is closed, marks a run going, waiting or ended. */
export function LookForMeControl() {
  const availability = useAgentAvailabilityWhenProvided();
  const state = useClientStateWhenProvided();
  const session = useRunSession();
  const held = useRunSessionState(session);
  const panelOpen = useAgentOpen();
  const saved = useAgentRunContext()?.saved;
  const showingSaved = useStoreSelector(saved?.view ?? NOT_SHOWING, (showing) => showing);
  const readOnly = useStoreSelector(state?.investigation ?? NO_INVESTIGATION, (investigation) => investigation?.record?.readOnly === true);
  const reasonId = useId();
  const oversight = useOversightShown();
  if ((availability !== 'available' && availability !== 'locked') || state === undefined) return null;
  if (oversight) {
    return (
      <OversightLocked className="header-ai header-ai-unavailable header-agent">
        <SearchMark className="header-ai-icon" />
        {AGENT_COPY.title}
      </OversightLocked>
    );
  }
  const greyedBy = availability === 'locked' ? ROLE_REASON : readOnly ? SAVE_COPY.closedTip : undefined;
  if (greyedBy !== undefined) {
    return (
      <span className="header-ai-wrap">
        <button type="button" className="header-ai header-ai-unavailable header-agent" aria-disabled="true" aria-describedby={reasonId} title={greyedBy}>
          <SearchMark className="header-ai-icon" />
          {AGENT_COPY.title}
        </button>
        <span id={reasonId} className="visually-hidden">
          {greyedBy}
        </span>
      </span>
    );
  }
  const open = panelOpen && !showingSaved;
  return (
    <RunButton
      state={state}
      session={session}
      held={held}
      open={open}
      onPress={() => {
        saved?.view.setState(false);
        state.presentation.setAgentOpen(!open);
      }}
    />
  );
}

/** The button that opens the run, with what the closed panel says of it: nothing while what it would be said from may not be drawn. */
function RunButton({ state, session, held, open, onPress }: { readonly state: ClientState; readonly session: RunSession | undefined; readonly held: RunSessionState; readonly open: boolean; readonly onPress: () => void }) {
  const followed = held.stage.kind === 'following' && !open ? held.stage.status?.held : undefined;
  const judged = useKept(state, followed, () => session?.reread());
  const mark = judged.withheld === undefined ? headerMarkOf(held, open) : 'none';
  return (
    <span className="header-ai-wrap">
      <button
        type="button"
        className={open ? 'header-ai header-ai-available header-ai-active header-agent' : 'header-ai header-ai-available header-agent'}
        aria-expanded={open}
        aria-describedby={mark === 'none' ? undefined : 'agent-mark-words'}
        onClick={onPress}
      >
        <SearchMark className="header-ai-icon" />
        {AGENT_COPY.title}
        {mark === 'none' ? null : <Mark mark={mark} />}
      </button>
      {mark === 'none' ? null : (
        <span id="agent-mark-words" className="visually-hidden">
          {MARK_WORDS[mark]}
        </span>
      )}
    </span>
  );
}
