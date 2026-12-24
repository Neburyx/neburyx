import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { useAgentAvailabilityWhenProvided, usePrincipalIdWhenProvided } from '../shell/shell-data.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { useOversightShown } from '../workspace/oversight-lock.js';
import type { RunSession, RunSessionState } from './run-session.js';
import type { RunSessions } from './run-sessions.js';
import type { RunViewEntryRegistry } from './run-view-entries.js';
import type { SavedListBinding } from './saved-list-view.js';

export interface AgentRunContextValue {
  readonly sessions: RunSessions;
  readonly entries: RunViewEntryRegistry;
  /** The caller's saved list, shown in the panel in place of the run when its entry opens it. */
  readonly saved?: SavedListBinding;
}

const AgentRunContext = createContext<AgentRunContextValue | undefined>(undefined);

export function AgentRunProvider({ value, children }: { readonly value: AgentRunContextValue; readonly children: ReactNode }) {
  return <AgentRunContext.Provider value={value}>{children}</AgentRunContext.Provider>;
}

export function useAgentRunContext(): AgentRunContextValue | undefined {
  return useContext(AgentRunContext);
}

const NO_SESSIONS = (): (() => void) => () => undefined;

const NO_INVESTIGATION = { getState: () => null, subscribe: () => () => undefined };

/** The run session of the person signed in and the investigation shown; none while either is not known, the server has not said the agent is available, or the investigation is another person's. The session is made, and the one before dropped, after render. */
export function useRunSession(): RunSession | undefined {
  const context = useAgentRunContext();
  const state = useClientStateWhenProvided();
  const principalId = usePrincipalIdWhenProvided();
  const available = useAgentAvailabilityWhenProvided() === 'available';
  const investigationId = useStoreSelector(state?.investigation ?? NO_INVESTIGATION, (held) => (held === null ? null : held.id));
  const sessions = context?.sessions;
  const oversight = useOversightShown();
  const known = available && !oversight && sessions !== undefined && principalId !== undefined && investigationId !== null;
  useEffect(() => {
    if (!known) return;
    sessions.sessionFor(principalId, investigationId);
  }, [known, sessions, principalId, investigationId]);
  const held = useSyncExternalStore(sessions?.subscribe ?? NO_SESSIONS, () => (known ? sessions.heldFor(principalId, investigationId) : undefined));
  return held;
}

const IDLE: RunSessionState = { stage: { kind: 'ready', starting: false }, endUnseen: false };
const NOTHING = { getState: () => IDLE, subscribe: () => () => undefined };

export function useRunSessionState(session: RunSession | undefined): RunSessionState {
  const store = session?.view ?? NOTHING;
  return useSyncExternalStore(store.subscribe, store.getState);
}
