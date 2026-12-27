import { useEffect, useState } from 'react';
import type { SavedCheckedListResponse } from '@neburyx/contracts';
import { usePersonAiGateWhenProvided } from '../shell/shell-data.js';
import { isServerFailure, type ApiClient } from '../api/client.js';
import { HeldNotice } from '../access/held-notice.js';
import type { Held } from '../access/gate.js';
import { useKept } from '../access/kept.js';
import { readKeptSavedList } from '../access/kept-reads.js';
import { useClientState, useClientStateWhenProvided } from '../state/context.js';
import { useStoreSelector, type Store } from '../state/store.js';
import { SAVE_COPY, savedByText } from './checked-list-copy.js';
import { SavedFooter } from './checked-list-save.js';
import { CheckedListItems } from './checked-list-view.js';
import { AGENT_COPY } from './copy.js';
import { savedListPresenceOf } from '../investigations/saved-list-presence.js';
import { useOversightShown } from '../workspace/oversight-lock.js';
import { useQuiet } from '../waiting.js';

type SavedListClient = Pick<ApiClient, 'getSavedCheckedList'>;

/** What the run panel needs to show the saved list of the investigation in place of the run: whether it shows it, the client that reads it, and the clock its times are read against. */
export interface SavedListBinding {
  readonly view: Store<boolean>;
  readonly client: SavedListClient;
  readonly now: () => Date;
}

/** Nothing is kept from a failed read or across reads. */
type Shown = { readonly kind: 'loading' } | { readonly kind: 'shown'; readonly saved: Held<SavedCheckedListResponse> } | { readonly kind: 'not-found' } | { readonly kind: 'error' };

const NO_INVESTIGATION = { getState: () => null, subscribe: () => () => undefined };
const NO_PRESENTATION = { getState: () => ({ agentOpen: false }), subscribe: () => () => undefined };

function announcementOf(shown: Shown): string {
  switch (shown.kind) {
    case 'loading':
      return SAVE_COPY.loadingSaved;
    case 'shown':
      return SAVE_COPY.savedListChip;
    case 'not-found':
      return SAVE_COPY.notAvailable;
    case 'error':
      return '';
    default: {
      const unreachable: never = shown;
      return unreachable;
    }
  }
}

/** Four placeholder bars and the line that the saved list is being read, with no count and no line of the list. */
function SavedListSkeleton() {
  return (
    <div className="saved-list-skeleton">
      <span className="skeleton-bar" data-width="150" aria-hidden="true" />
      <span className="skeleton-bar" data-width="330" aria-hidden="true" />
      <span className="skeleton-bar" data-width="260" aria-hidden="true" />
      <span className="skeleton-bar" data-width="330" aria-hidden="true" />
      <p className="saved-list-reading" aria-hidden="true">
        {SAVE_COPY.loadingSaved}
      </p>
    </div>
  );
}

/** The saved list of the investigation in the run panel, the reader's own else its newest, as the route answers it, on a closed investigation and on an open one: read once each time it is shown and again when the masking changes, with no Save, no Run again, no tabs and no switcher. */
export function SavedListPanel({ binding }: { readonly binding: SavedListBinding }) {
  const state = useClientState();
  const investigationId = useStoreSelector(state.investigation, (held) => held.id);
  const readOnly = useStoreSelector(state.investigation, (held) => held.record?.readOnly === true);
  const mask = useStoreSelector(state.mask, (held) => held);
  const [shown, setShown] = useState<Shown>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setShown({ kind: 'loading' });
    if (investigationId === null) return undefined;
    const controller = new AbortController();
    void readKeptSavedList(binding.client, state.investigation.getState().sourceId, investigationId, mask, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setShown({ kind: 'shown', saved: result.value });
      else setShown(isServerFailure(result.failure) && result.failure.code === 'NOT_FOUND' ? { kind: 'not-found' } : { kind: 'error' });
    });
    return () => controller.abort();
  }, [binding, investigationId, mask, attempt]);
  const now = binding.now();
  const judged = useKept(state, shown.kind === 'shown' ? shown.saved : undefined, () => setAttempt((count) => count + 1));
  const saved = judged.content;
  const quiet = useQuiet(judged.withheld === 'checking');
  const loading = shown.kind === 'loading' || (judged.withheld === 'checking' && !quiet);
  return (
    <>
      <div className="agent-body">
        <div className="checked-list saved-list" aria-busy={shown.kind === 'loading'}>
          <p className="visually-hidden" aria-live="polite">
            {judged.withheld === undefined ? announcementOf(shown) : loading ? SAVE_COPY.loadingSaved : ''}
          </p>
          {loading ? <SavedListSkeleton /> : null}
          {judged.withheld === 'unchecked' ? <HeldNotice why="unchecked" onRetry={judged.retry} announced /> : null}
          {shown.kind === 'error' ? (
            <div className="checked-list-save">
              <p className="checked-list-save-failed" role="alert">
                {SAVE_COPY.couldNotShow}
              </p>
              <p>
                <button type="button" className="secondary" onClick={() => setAttempt((count) => count + 1)}>
                  {AGENT_COPY.tryAgain}
                </button>
              </p>
            </div>
          ) : null}
          {shown.kind === 'not-found' ? <p className="checked-list-unavailable">{SAVE_COPY.notAvailable}</p> : null}
          {saved === undefined ? null : (
            <>
              <p className="saved-list-head">
                <span className="checked-list-chip checked-list-chip-completed">{SAVE_COPY.savedListChip}</span>
                <span className="saved-list-by">{savedByText(saved.savedAt, now, saved.saverName)}</span>
              </p>
              <CheckedListItems list={saved.list} limits={undefined} saved />
            </>
          )}
        </div>
      </div>
      {saved !== undefined ? (
        <div className="agent-foot">
          <div className="checked-list-foot">
            <p className="checked-list-fixed">{SAVE_COPY.fixedLine}</p>
            {readOnly ? <p className="checked-list-save">{SAVE_COPY.closed}</p> : <SavedFooter savedAt={saved.savedAt} now={now} />}
          </div>
        </div>
      ) : null}
    </>
  );
}

const NONE_KNOWN: ReadonlySet<string> = new Set();
const NO_PRESENCE = { getState: () => NONE_KNOWN, subscribe: () => () => undefined };

/** Whether the caller has a saved list of the investigation they can open, as the read of the investigation said or a save on this page added: the entry reads nothing of its own. */
function useSavedListExists(binding: SavedListBinding | undefined): boolean {
  const state = useClientStateWhenProvided();
  const investigationId = useStoreSelector(state?.investigation ?? NO_INVESTIGATION, (held) => (held === null ? null : held.id));
  const known = useStoreSelector(state === undefined ? NO_PRESENCE : savedListPresenceOf(state).held, (held) => held);
  return binding !== undefined && investigationId !== null && known.has(investigationId);
}

/** The header's read-only entry `Saved checked list`: shown beside Look for me whenever the caller can open a saved list of the investigation, open or closed, and whether or not the agent is available, to a person who may use AI features; it opens the run panel on that list and never starts a run. */
export function SavedListEntry({ binding }: { readonly binding: SavedListBinding | undefined }) {
  const state = useClientStateWhenProvided();
  const exists = useSavedListExists(binding);
  const open = useStoreSelector(state?.presentation.view ?? NO_PRESENTATION, (view) => view.agentOpen);
  const showing = useStoreSelector(binding?.view ?? { getState: () => false, subscribe: () => () => undefined }, (held) => held);
  const gate = usePersonAiGateWhenProvided();
  const oversight = useOversightShown();
  // a saved checked list is its person's own, and none is offered of another's investigation
  if (state === undefined || binding === undefined || !exists || gate !== undefined || oversight) return null;
  const active = open && showing;
  return (
    <span className="header-ai-wrap">
      <button
        type="button"
        className={active ? 'header-ai header-saved-list header-ai-active' : 'header-ai header-saved-list'}
        aria-expanded={active}
        onClick={() => {
          if (active) {
            state.presentation.setAgentOpen(false);
            return;
          }
          binding.view.setState(true);
          state.presentation.setAgentOpen(true);
        }}
      >
        {SAVE_COPY.entry}
      </button>
    </span>
  );
}
