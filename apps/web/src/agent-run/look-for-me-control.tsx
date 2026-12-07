import { useAgentAvailabilityWhenProvided } from '../shell/shell-data.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { useRunSession, useRunSessionState } from './agent-context.js';
import { AGENT_COPY } from './copy.js';
import { SearchMark } from './search-mark.js';
import { ENDED_STATES, type RunSessionState } from './run-session.js';

/** What the closed panel's button says of the run: going, waiting for the person, or ended and not yet looked at. */
export type HeaderMark = 'none' | 'running' | 'waiting' | 'ended';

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

/** The header's "Look for me" button: shown only where the server says the agent is available, with no dimmed form and no reason; it opens or closes the run panel and, while the panel is closed, marks a run going, waiting or ended. */
export function LookForMeControl() {
  const availability = useAgentAvailabilityWhenProvided();
  const state = useClientStateWhenProvided();
  const session = useRunSession();
  const held = useRunSessionState(session);
  const open = useAgentOpen();
  if (availability !== 'available' || state === undefined) return null;
  const mark = headerMarkOf(held, open);
  return (
    <span className="header-ai-wrap">
      <button
        type="button"
        className={open ? 'header-ai header-ai-available header-ai-active header-agent' : 'header-ai header-ai-available header-agent'}
        aria-expanded={open}
        aria-describedby={mark === 'none' ? undefined : 'agent-mark-words'}
        onClick={() => state.presentation.setAgentOpen(!open)}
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
