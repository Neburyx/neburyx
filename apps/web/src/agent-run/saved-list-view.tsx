import { useEffect, useState } from 'react';
import type { SavedCheckedListResponse } from '@neburyx/contracts';
import { isServerFailure, type ApiClient } from '../api/client.js';
import { useClientState, useClientStateWhenProvided } from '../state/context.js';
import { useStoreSelector, type Store } from '../state/store.js';
import { CHECKED_LIST_COPY, SAVE_COPY, savedByText } from './checked-list-copy.js';
import { SavedFooter } from './checked-list-save.js';
import { CheckedListItems, CheckedListSkeleton } from './checked-list-view.js';
import { AGENT_COPY } from './copy.js';

type SavedListClient = Pick<ApiClient, 'getSavedCheckedList'>;

/** What the run panel needs to show the caller's saved list in place of the run: whether it shows it, the client that reads it, and the clock its times are read against. */
export interface SavedListBinding {
  readonly view: Store<boolean>;
  readonly client: SavedListClient;
  readonly now: () => Date;
}

/** Nothing is kept from a failed read or across reads. */
type Shown = { readonly kind: 'loading' } | { readonly kind: 'shown'; readonly saved: SavedCheckedListResponse } | { readonly kind: 'not-found' } | { readonly kind: 'error' };

const NO_INVESTIGATION = { getState: () => null, subscribe: () => () => undefined };
const NO_PRESENTATION = { getState: () => ({ agentOpen: false }), subscribe: () => () => undefined };

function announcementOf(shown: Shown): string {
  switch (shown.kind) {
    case 'loading':
      return SAVE_COPY.loadingSaved;
    case 'shown':
      return SAVE_COPY.savedListChip;
    case 'not-found':
      return CHECKED_LIST_COPY.notAvailable;
    case 'error':
      return SAVE_COPY.couldNotShow;
    default: {
      const unreachable: never = shown;
      return unreachable;
    }
  }
}

/** The caller's saved list in the run panel, on a closed investigation and on an open one: read once each time it is shown and again when the masking changes, with no Save, no Run again, no tabs and no switcher. */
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
    void binding.client.getSavedCheckedList(investigationId, mask, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setShown({ kind: 'shown', saved: result.value });
      else setShown(isServerFailure(result.failure) && result.failure.code === 'NOT_FOUND' ? { kind: 'not-found' } : { kind: 'error' });
    });
    return () => controller.abort();
  }, [binding, investigationId, mask, attempt]);
  const now = binding.now();
  return (
    <>
      <div className="agent-body">
        <div className="checked-list saved-list" aria-busy={shown.kind === 'loading'}>
          <p className="visually-hidden" aria-live="polite">
            {announcementOf(shown)}
          </p>
          {shown.kind === 'loading' ? <CheckedListSkeleton /> : null}
          {shown.kind === 'error' ? (
            <div className="checked-list-save">
              <p className="checked-list-save-failed">{SAVE_COPY.couldNotShow}</p>
              <p>
                <button type="button" className="secondary" onClick={() => setAttempt((count) => count + 1)}>
                  {AGENT_COPY.tryAgain}
                </button>
              </p>
            </div>
          ) : null}
          {shown.kind === 'not-found' ? <p className="checked-list-unavailable">{CHECKED_LIST_COPY.notAvailable}</p> : null}
          {shown.kind === 'shown' ? (
            <>
              <p className="saved-list-head">
                <span className="checked-list-chip checked-list-chip-completed">{SAVE_COPY.savedListChip}</span>
                <span className="saved-list-by">{savedByText(shown.saved.savedAt, now, shown.saved.saverName)}</span>
              </p>
              <CheckedListItems list={shown.saved.list} limits={undefined} saved />
            </>
          ) : null}
        </div>
      </div>
      {shown.kind === 'shown' ? (
        <div className="agent-foot">
          <div className="checked-list-foot">
            <p className="checked-list-fixed">{CHECKED_LIST_COPY.fixedLine}</p>
            {readOnly ? <p className="checked-list-save">{SAVE_COPY.closed}</p> : <SavedFooter savedAt={shown.saved.savedAt} now={now} />}
          </div>
        </div>
      ) : null}
    </>
  );
}

/** Whether the caller has a saved list of the investigation they can open: read when the investigation, its status or the masking changes and when the panel closes (a save may have happened in it), and kept as it was while the panel is open; a failed read shows no entry. */
function useSavedListExists(binding: SavedListBinding | undefined): boolean {
  const state = useClientStateWhenProvided();
  const investigationId = useStoreSelector(state?.investigation ?? NO_INVESTIGATION, (held) => (held === null ? null : held.id));
  const status = useStoreSelector(state?.investigation ?? NO_INVESTIGATION, (held) => (held === null ? undefined : held.record?.status));
  const mask = useStoreSelector(state?.mask ?? { getState: () => false, subscribe: () => () => undefined }, (held) => held);
  const open = useStoreSelector(state?.presentation.view ?? NO_PRESENTATION, (view) => view.agentOpen);
  const [exists, setExists] = useState(false);
  useEffect(() => setExists(false), [binding, investigationId]);
  useEffect(() => {
    if (open || binding === undefined || investigationId === null) return undefined;
    const controller = new AbortController();
    void binding.client.getSavedCheckedList(investigationId, mask, controller.signal).then((result) => {
      if (!controller.signal.aborted) setExists(result.ok);
    });
    return () => controller.abort();
  }, [binding, investigationId, status, mask, open]);
  return exists;
}

/** The header's read-only entry `Saved checked list`: shown beside Look for me whenever the caller can open a saved list of the investigation, open or closed, and whether or not the agent is available; it opens the run panel on that list and never starts a run. */
export function SavedListEntry({ binding }: { readonly binding: SavedListBinding | undefined }) {
  const state = useClientStateWhenProvided();
  const exists = useSavedListExists(binding);
  const open = useStoreSelector(state?.presentation.view ?? NO_PRESENTATION, (view) => view.agentOpen);
  const showing = useStoreSelector(binding?.view ?? { getState: () => false, subscribe: () => () => undefined }, (held) => held);
  if (state === undefined || binding === undefined || !exists) return null;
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
