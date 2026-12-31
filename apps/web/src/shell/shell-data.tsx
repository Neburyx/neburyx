import { type ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import type { AiStatusResponse, MeResponse, SourcesResponse } from '@neburyx/contracts';
import type { ApiClient, ApiFailure, ApiResult } from '../api/client.js';
import { peopleSignIn } from '../session/identity-mode.js';
import { boundedRead } from '../api/read-wait.js';
import { createRequestStore } from '../api/request-store.js';
import type { RequestState } from '../api/use-request.js';
import { createStore, useStoreSelector, type ReadableStore } from '../state/store.js';
import { isViewOnly, signedInPerson } from './person.js';
import { useOversightShown } from '../workspace/oversight-lock.js';

export interface ShellData {
  readonly me: RequestState<MeResponse>;
  readonly aiStatus: RequestState<AiStatusResponse>;
  /** Features the server has refused as off since the status was last read. */
  readonly refusedAi: readonly AiFeature[];
  /** Reads the status again, after a change of it or a refusal of the feature. */
  readonly rereadAi: (refused?: AiFeature) => void;
  readonly sources: RequestState<SourcesResponse>;
  readonly reload: () => void;
  readonly reloadSources: () => void;
  readonly reloadMe: () => void;
  readonly adminRefusal?: ApiFailure | undefined;
  readonly refuseAdminRead?: (reason: ApiFailure) => void;
  readonly reconcileAdminPage?: (visible: readonly string[], first: boolean, last: boolean) => void;
  /** The organization's name, read once where people sign in; none is set, or the read failed, is `undefined`. */
  readonly organization?: string | undefined;
}

export interface ShellDataStore extends ReadableStore<ShellData> {
  /** Lets a store that waits send its reads; the provider calls it. */
  readonly start: () => void;
}

/**
 * Reads the principal and the configured sources once, outside React; every part of the shell reads these answers. With `whenProvided`
 * nothing is sent before the store is provided to a page, so that a page outside the application asks for none of it.
 */
export function createShellData(client: ApiClient, { whenProvided = false }: { readonly whenProvided?: boolean } = {}): ShellDataStore {
  let start = (): void => undefined;
  const started = whenProvided
    ? new Promise<void>((resolve) => {
        start = resolve;
      })
    : undefined;
  const once = <T,>(read: (signal: AbortSignal) => Promise<T>) => (started === undefined ? read : (signal: AbortSignal) => started.then(() => read(signal)));
  const me = createRequestStore(once((signal) => client.getMe(signal)));
  const aiStatus = createRequestStore(once((signal) => client.getAiStatus(signal)));
  const sources = createRequestStore(once((own) => boundedRead((signal) => client.getSources(signal), own)));
  // a feature the server refused is not offered on the strength of an older answer, until the status is read again
  let refusedAi: readonly AiFeature[] = [];
  const rereadAi = (refused?: AiFeature): void => {
    if (refused !== undefined && !refusedAi.includes(refused)) refusedAi = [...refusedAi, refused];
    aiStatus.reload();
  };
  const reload = (): void => {
    me.reload();
    aiStatus.reload();
    sources.reload();
  };
  let organization: string | undefined;
  let organizationAsked = false;
  let adminRefusal: ApiFailure | undefined;
  const refuseAdminRead = (reason: ApiFailure) => {
    if (adminRefusal !== undefined) return;
    adminRefusal = reason;
    sources.cancel();
    sources.setState({ phase: 'failed', failure: reason });
    // Recheck once. A still-current role is not permission to repeat the refused request.
    me.reload();
  };
  const reloadMe = () => {
    const refused = adminRefusal !== undefined;
    adminRefusal = undefined;
    me.reload();
    if (refused) sources.reload();
  };
  // A test refreshes console details and ordinary health independently. Restrict an
  // older health read to the pages seen since it started, without losing its fresh states.
  let pendingVisibility: ReadonlySet<string> | undefined;
  const reconcileAdminPage = (visible: readonly string[], first: boolean, last: boolean) => {
    if (adminRefusal !== undefined) return;
    const allowed = new Set(visible);
    const low = visible[0];
    const high = visible.at(-1);
    const keep = (id: string) => allowed.has(id) ||
      (!first && (low === undefined || id < low)) || (!last && (high === undefined || id > high));
    const answer = sources.getState();
    if (answer.phase === 'loading') {
      const grants = pendingVisibility ?? answeredData(me.getState())?.sources.map(({ sourceId }) => sourceId);
      if (grants !== undefined) pendingVisibility = new Set([...grants].filter(keep));
    }
    if ((answer.phase !== 'ready' && answer.phase !== 'loading') || answer.data === undefined) return;
    const items = answer.data.items.filter(({ id }) => keep(id));
    if (items.length !== answer.data.items.length) {
      sources.setState({ ...answer, data: { ...answer.data, items } });
    }
  };
  const combine = (): ShellData => ({ me: me.getState(), aiStatus: aiStatus.getState(), refusedAi, rereadAi, sources: sources.getState(), organization, reload, reloadSources: sources.reload, reloadMe, adminRefusal, refuseAdminRead, reconcileAdminPage });
  const store = createStore(combine());
  let unidentified = false;
  let owner: string | undefined;
  me.subscribe(() => {
    const id = answeredData(me.getState())?.principal.id;
    // SessionWatch leaves the page on a change of person. An earlier answer, even one still on its way, cannot be shown in the meantime.
    if (id !== undefined && owner !== undefined && id !== owner) sources.reset();
    owner ??= id;
    const identity = me.getState();
    if (adminRefusal !== undefined && identity.phase === 'ready' && identity.failure === undefined &&
        owner === id && signedInPerson(identity.data)?.role === 'administrator' && identity.data.sources.length === 0) {
      adminRefusal = undefined;
      sources.setState({ phase: 'ready', data: { items: [], nextCursor: null } });
    }
    store.setState(combine());
    if (retainedFailure(me.getState()) !== undefined) unidentified = true;
    else if (unidentified && answeredData(me.getState()) !== undefined) {
      unidentified = false;
      // where people sign in, the client sent nothing while it could not tell who was there, so what gave up waiting is read again
      if (answeredData(me.getState())?.identityMode !== 'none') {
        if (retainedFailure(aiStatus.getState()) !== undefined) aiStatus.reload();
        if (retainedFailure(sources.getState()) !== undefined) sources.reload();
      }
    }
    if (organizationAsked || !peopleSignIn(answeredData(me.getState())?.identityMode)) return;
    organizationAsked = true;
    void client.getSignInFacts().then((facts) => {
      organization = facts.ok ? (facts.value.organization ?? undefined) : undefined;
      store.setState(combine());
    });
  });
  aiStatus.subscribe(() => {
    const answer = aiStatus.getState();
    if (answer.phase === 'ready' && answer.failure === undefined) refusedAi = [];
    store.setState(combine());
  });
  sources.subscribe(() => {
    const answer = sources.getState();
    const visible = pendingVisibility;
    if (answer.phase !== 'loading') pendingVisibility = undefined;
    if (answer.phase === 'ready' && visible !== undefined) {
      const items = answer.data.items.filter(({ id }) => visible.has(id));
      if (items.length !== answer.data.items.length) {
        sources.setState({ ...answer, data: { ...answer.data, items } });
        return;
      }
    }
    // A retry normally keeps the last list. After a refusal it must start without one.
    if (answer.phase === 'ready' && (answer.failure?.code === 'ACCESS_DENIED' || answer.failure?.code === 'UNAUTHENTICATED')) {
      sources.setState({ phase: 'failed', failure: answer.failure });
      return;
    }
    store.setState(combine());
  });
  return { ...store, start };
}

const ShellDataContext = createContext<ReadableStore<ShellData> | undefined>(undefined);

export function ShellDataProvider({ store, children }: { readonly store: ReadableStore<ShellData> & Partial<Pick<ShellDataStore, 'start'>>; readonly children: ReactNode }) {
  useEffect(() => store.start?.(), [store]);
  // where people sign in, an administrator can switch a feature while the page is away
  useEffect(() => {
    const back = (): void => {
      const data = store.getState();
      if (peopleSignIn(answeredData(data.me)?.identityMode)) data.rereadAi();
    };
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [store]);
  return <ShellDataContext.Provider value={store}>{children}</ShellDataContext.Provider>;
}

function useShellStore(): ReadableStore<ShellData> {
  const store = useContext(ShellDataContext);
  if (store === undefined) throw new Error('the shell data is not provided');
  return store;
}

export function useShellData(): ShellData {
  return useStoreSelector(useShellStore(), (data) => data);
}

const NO_ONE: ReadableStore<undefined> = { getState: () => undefined, subscribe: () => () => undefined };

/** The signed-in person's ID when the shell data is provided, and nothing in a part of the app drawn without it (a test of one tool). */
export function usePrincipalIdWhenProvided(): string | undefined {
  const store = useContext(ShellDataContext);
  const principal = useStoreSelector<ShellData | undefined, string | undefined>(store ?? NO_ONE, (data) => (data === undefined ? undefined : answeredData(data.me)?.principal.id));
  return principal;
}

/** Whether people sign in here, so a person's access can change while the page is open; nobody does on a page without shell data. */
export function usePeopleSignInWhenProvided(): boolean {
  const store = useContext(ShellDataContext);
  return useStoreSelector<ShellData | undefined, boolean>(store ?? NO_ONE, (data) => data !== undefined && peopleSignIn(answeredData(data.me)?.identityMode));
}

export function overviewSources({ me, sources }: ShellData): SourcesResponse['items'] | undefined {
  if (me.phase !== 'ready' || me.failure !== undefined) return undefined;
  const granted = new Set(me.data.sources.map((entry) => entry.sourceId));
  return answeredData(sources)?.items.filter((item) => granted.has(item.id));
}

export function useAdministrationWhenProvided(): boolean {
  const store = useContext(ShellDataContext);
  return useStoreSelector<ShellData | undefined, boolean>(store ?? NO_ONE, (data) => {
    const me = data?.me;
    return data?.adminRefusal === undefined && me?.phase === 'ready' && me.failure === undefined && signedInPerson(me.data)?.role === 'administrator';
  });
}

/** Whether the person can save nothing and export nothing, so the controls that would are locked; nothing is locked on a page without shell data. */
export function useViewOnlyWhenProvided(): boolean {
  const store = useContext(ShellDataContext);
  return useStoreSelector<ShellData | undefined, boolean>(store ?? NO_ONE, (data) => isViewOnly(data === undefined ? undefined : answeredData(data.me)));
}

/** What a person may do with saved patterns: change them, run them only, or not known while who they are is not here, is being read again or could not be; on a page without shell data they may change them. */
export type PatternRole = 'writer' | 'viewer' | 'unknown';

export function usePatternRoleWhenProvided(): PatternRole {
  const store = useContext(ShellDataContext);
  // over another person's investigation nothing is saved, copied, changed or deleted, whatever the role allows
  const oversight = useOversightShown();
  const held = useStoreSelector<ShellData | undefined, PatternRole>(store ?? NO_ONE, (data) => {
    if (data === undefined) return 'writer';
    // what was read before stands for nothing once the server has refused it: only a finished read says what the person may do
    if (data.me.phase !== 'ready' || data.me.failure !== undefined) return 'unknown';
    return data.me.data.capabilities.includes('save') ? 'writer' : 'viewer';
  });
  return oversight ? 'unknown' : held;
}

/** Reads who the person is again, for an answer that says their role no longer allows what was offered; nothing on a page without shell data. */
export function useReloadMeWhenProvided(): () => void {
  const store = useContext(ShellDataContext);
  return useCallback(() => store?.getState().reloadMe(), [store]);
}

/** Asks for the person's record again and answers once it is here, after everyone who follows the shell data has been told. */
export function readMeNow(store: ReadableStore<ShellData>): Promise<ApiResult<MeResponse>> {
  return new Promise((resolve) => {
    const unsubscribe = store.subscribe(() => {
      const { me } = store.getState();
      if (me.phase === 'idle' || me.phase === 'loading') return;
      unsubscribe();
      const failure = retainedFailure(me);
      resolve(failure === undefined && me.phase === 'ready' ? { ok: true, value: me.data } : { ok: false, failure: failure ?? { code: 'UNEXPECTED_FAILURE' } });
    });
    store.getState().reloadMe();
  });
}

/** `readMeNow` on a page with shell data, and nothing on one without. */
export function useReadMeWhenProvided(): (() => Promise<ApiResult<MeResponse>>) | undefined {
  const store = useContext(ShellDataContext);
  return useMemo(() => (store === undefined ? undefined : () => readMeNow(store)), [store]);
}

export type AiFeature = 'ask' | 'summary' | 'assistant';

/** What one AI feature is to this person: `pending` while who they are or the status of the features is not here, `locked` when their role may not use AI features, `unknown` when who they are could not be read, `unavailable` when the status says no or its read failed, and on a page without shell data. */
export type AiAvailability = 'pending' | 'available' | 'unavailable' | 'locked' | 'unknown';

export type PersonAiGate = 'pending' | 'locked' | 'unknown';

function personGateOf(data: ShellData): PersonAiGate | undefined {
  const me = answeredData(data.me);
  if (me === undefined) return retainedFailure(data.me) === undefined ? 'pending' : 'unknown';
  return me.capabilities.includes('ai') ? undefined : 'locked';
}

function aiAvailabilityOf(data: ShellData | undefined, feature: AiFeature): AiAvailability {
  if (data === undefined) return 'unavailable';
  const gate = personGateOf(data);
  if (gate !== undefined) return gate;
  if (data.refusedAi.includes(feature)) return 'unavailable';
  const status = answeredData(data.aiStatus);
  if (status === undefined) return retainedFailure(data.aiStatus) === undefined ? 'pending' : 'unavailable';
  return status[feature].available ? 'available' : 'unavailable';
}

/** What the last answered status says of a feature, whatever a refusal has said since; nothing before an answer and on a page without shell data. */
export function useAiStatusAnswerWhenProvided(feature: AiFeature): boolean | undefined {
  const store = useContext(ShellDataContext);
  return useStoreSelector<ShellData | undefined, boolean | undefined>(store ?? NO_ONE, (data) => (data === undefined ? undefined : answeredData(data.aiStatus)?.[feature].available));
}

/** What the person's capabilities say on their own; nothing when they may use AI features, and on a page without shell data. */
export function usePersonAiGateWhenProvided(): PersonAiGate | undefined {
  const store = useContext(ShellDataContext);
  return useStoreSelector<ShellData | undefined, PersonAiGate | undefined>(store ?? NO_ONE, (data) => (data === undefined ? undefined : personGateOf(data)));
}

export function useAiAvailabilityWhenProvided(feature: AiFeature): AiAvailability {
  const store = useContext(ShellDataContext);
  return useStoreSelector<ShellData | undefined, AiAvailability>(store ?? NO_ONE, (data) => aiAvailabilityOf(data, feature));
}

/** Asks for the status of the AI features again; on a page without shell data, nothing. */
export function useRereadAiWhenProvided(): (refused?: AiFeature) => void {
  const store = useContext(ShellDataContext);
  return useCallback((refused?: AiFeature) => store?.getState().rereadAi(refused), [store]);
}

/** Calls `stop` when a feature that was on offer stops being so while the caller is drawn, so that what is out is given up. */
export function useWhenAiTurnsOff(feature: AiFeature, stop: () => void): void {
  const availability = useAiAvailabilityWhenProvided(feature);
  const was = useRef(availability);
  useEffect(() => {
    if (was.current === 'available' && availability === 'unavailable') stop();
    was.current = availability;
  });
}

/** What the agent is to this person: as for a feature, and `unavailable` when the status says nothing of the agent (an older server). A person whose role may not use it is `locked` only where the deployment has the agent. */
function agentAvailabilityOf(data: ShellData | undefined): AiAvailability {
  if (data === undefined) return 'unavailable';
  const status = answeredData(data.aiStatus);
  if (status === undefined) return retainedFailure(data.aiStatus) === undefined ? 'pending' : 'unavailable';
  return status.agent?.available === true ? (personGateOf(data) ?? 'available') : 'unavailable';
}

export function useAgentAvailabilityWhenProvided(): AiAvailability {
  const store = useContext(ShellDataContext);
  return useStoreSelector<ShellData | undefined, AiAvailability>(store ?? NO_ONE, agentAvailabilityOf);
}

/** The words a message may hold, from the status of the AI features; nothing while the assistant is not available or the status is not here. */
export function useAssistantWordLimitWhenProvided(): number | undefined {
  const store = useContext(ShellDataContext);
  return useStoreSelector<ShellData | undefined, number | undefined>(store ?? NO_ONE, (data) => {
    const status = data === undefined ? undefined : answeredData(data.aiStatus);
    return status?.assistant.available === true ? status.assistant.messageWords : undefined;
  });
}

/** The model the operator configured for the Assistant, from the status of the AI features; nothing while it is not available or the status is not here. */
export function useAssistantModelWhenProvided(): string | undefined {
  const store = useContext(ShellDataContext);
  return useStoreSelector<ShellData | undefined, string | undefined>(store ?? NO_ONE, (data) => {
    const status = data === undefined ? undefined : answeredData(data.aiStatus);
    return status?.assistant.available === true ? status.assistant.model : undefined;
  });
}

/** The shell data when it is provided, and nothing in a part of the app drawn without it. */
export function useShellDataWhenProvided(): ShellData | undefined {
  const store = useContext(ShellDataContext);
  return useStoreSelector<ShellData | undefined, ShellData | undefined>(store ?? NO_ONE, (data) => data);
}

export function answeredData<T>(state: RequestState<T>): T | undefined {
  return state.phase === 'ready' || state.phase === 'loading' ? state.data : undefined;
}

export function retainedFailure<T>(state: RequestState<T>) {
  return state.phase === 'failed' || state.phase === 'ready' ? state.failure : undefined;
}
