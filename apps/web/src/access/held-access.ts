import { useEffect, useState } from 'react';
import type { MeResponse } from '@neburyx/contracts';
import type { RequestSource } from '../api/reveal-requests.js';
import { answeredData, readMeNow, retainedFailure, useReadMeWhenProvided, type ShellData } from '../shell/shell-data.js';
import type { ClientState } from '../state/client-state.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { useStoreSelector, type ReadableStore } from '../state/store.js';
import { askedNow, heldAccessOf, heldUnderOf, isOutOfDate, tagsKeyOf, UNREAD, type Bound, type HeldRecord, type Standing } from './held-record.js';
import type { HeldUnder, Made } from './held-made.js';

export { askedOnce, heldAccessOf, heldUnderOf, isOutOfDate, tagsKeyOf, UNREAD, type HeldAccess, type Standing } from './held-record.js';

/** A request was answered that its source is unavailable: the record is read before anything more of that source is drawn. A request that names none is about the source shown. One that names an investigation never shown here has no source to hold back, and the record is read all the same. */
export function recheckSource(state: ClientState, source: RequestSource | undefined): void {
  const shown = state.investigation.getState();
  const named = source === undefined ? shown.sourceId : 'sourceId' in source ? source.sourceId : (state.sourceOfInvestigation(source.investigationId) ?? (shown.id === source.investigationId ? shown.sourceId : null));
  const held = heldAccessOf(state);
  if (named === null && source !== undefined && held.watched()) held.reread();
  else held.recheck(named);
}

/** Gives the holders of results each reading of the person's record. */
export function bindHeldAccess(state: ClientState, shell: ReadableStore<ShellData>): void {
  const held = heldAccessOf(state) as Bound;
  held.bind(() => readMeNow(shell));
  let followed: MeResponse | undefined;
  const check = (): void => {
    const request = shell.getState().me;
    const me = answeredData(request);
    if (me === undefined) return;
    if (retainedFailure(request) !== undefined) held.lose();
    else if (me !== followed) {
      followed = me;
      held.follow(me, () => shell.getState().reloadMe());
    }
  };
  shell.subscribe(check);
  check();
}

/**
 * The standing of what a panel is about to draw. Where people sign in and something is held when the panel is mounted, the record is read before anything is drawn (`checking`);
 * a record that cannot be read leaves what is held `unchecked`, and `again` asks once more.
 */
export function useStanding(state: ClientState, made: Made | undefined, holds: boolean): { readonly standing: Standing | 'checking'; readonly again: () => void } {
  const access = heldAccessOf(state);
  const { me } = useStoreSelector(access.record, (record) => record);
  const readMe = useReadMeWhenProvided();
  const signedIn = me !== undefined && me.identityMode !== 'none';
  const [read, setRead] = useState<'checking' | 'read' | 'failed'>(() => (holds && signedIn && readMe !== undefined ? 'checking' : 'read'));
  useEffect(() => {
    if (read !== 'checking' || readMe === undefined) return undefined;
    let live = true;
    void readMe().then((result) => {
      if (live) setRead(result.ok ? 'read' : 'failed');
    });
    return () => {
      live = false;
    };
  }, [read, readMe]);
  // before the first answer nothing is known either way
  const unanswered = useStoreSelector(access.record, (record) => holds && made?.under !== undefined && access.watched() && record.me === undefined && !record.failed);
  const pausing = made !== undefined && access.pausing(made.sourceId);
  const standing = read === 'checking' || unanswered || pausing ? 'checking' : read === 'failed' ? 'unchecked' : access.standing(made);
  // where nobody signs in there is nothing to compare with, so nothing is read again
  return { standing, again: () => setRead(readMe === undefined || me?.identityMode === 'none' ? 'read' : 'checking') };
}

/** How something held stands, followed as the record is read; current while nothing is held, and in a part of the app drawn without its state, where nobody's record is read. */
export function useHeld(state: ClientState | undefined, made: Made | undefined): Standing {
  const access = state === undefined ? undefined : heldAccessOf(state);
  return useStoreSelector(access?.record ?? UNREAD, () => (access === undefined || made === undefined ? 'current' : access.standing(made)));
}

/** Calls `heed` when a source that had tags has others. A source that has none for a while is not a change. */
export function onTagsChanged(state: ClientState, heed: () => void): () => void {
  const access = heldAccessOf(state);
  const known = new Map<string, string>();
  const note = (): boolean => {
    let changed = false;
    for (const source of access.record.getState().me?.sources ?? []) {
      const key = tagsKeyOf(heldUnderOf(source));
      if (key === undefined) continue;
      const before = known.get(source.sourceId);
      if (before !== undefined && before !== key) changed = true;
      known.set(source.sourceId, key);
    }
    return changed;
  };
  note();
  return access.record.subscribe(() => {
    if (note()) heed();
  });
}

/** Whether a view may offer what is listed from a source, drawn again as the record is read. A view drawn without the app's state offers everything. */
export function useOffers(): { readonly offerable: (sourceId: string) => boolean; readonly reread: () => void } {
  const state = useClientStateWhenProvided();
  const access = state === undefined ? undefined : heldAccessOf(state);
  useStoreSelector(access?.record ?? UNREAD, (record) => record);
  return { offerable: (sourceId) => access?.offerable(sourceId) ?? true, reread: () => access?.reread() };
}

/** Whether something read by reference under an access may still be drawn: the record still gives its source that access. Current wherever nobody's record is read. */
export function useReadUnder(): { readonly given: (sourceId: string, access: string | undefined) => boolean; readonly moved: (sourceId: string, access: string | undefined) => boolean; readonly now: (sourceId: string) => string | undefined; readonly reread: () => void; readonly record: HeldRecord } {
  const state = useClientStateWhenProvided();
  const held = state === undefined ? undefined : heldAccessOf(state);
  const record = useStoreSelector(held?.record ?? UNREAD, (value) => value);
  return {
    given: (sourceId, access) => held === undefined || !held.watched() || (access !== undefined && held.offerable(sourceId) && held.accessOf(sourceId) === access),
    moved: (sourceId, access) => held !== undefined && held.watched() && record.me !== undefined && held.accessOf(sourceId) !== access,
    now: (sourceId) => held?.accessOf(sourceId),
    reread: () => held?.reread(),
    record,
  };
}

/** Whether a type is restricted for the person on the source; a source that gives no tag for now is not judged. */
export const useRestricted = (state: ClientState | undefined, sourceId: string | null | undefined): boolean =>
  useStoreSelector(state === undefined ? UNREAD : heldAccessOf(state).record, ({ me }) => me?.sources.some((source) => source.sourceId === sourceId && (source as { readonly reusable?: boolean }).reusable === false && heldUnderOf(source) !== undefined) ?? false);

/**
 * Whether a row the server listed from a source may be drawn: under the access it was read under, and, where a type is restricted for the person, only from a reading that is not being made again. A row that
 * names no access, of a source the record does not list, is as the server gave it; one that names an access is not drawn once its source is not listed.
 */
export function useListedRows(): { readonly mayDraw: (row: { readonly sourceId: string }, latest: boolean) => boolean; readonly reread: () => void } {
  const state = useClientStateWhenProvided();
  const access = state === undefined ? undefined : heldAccessOf(state);
  useStoreSelector(access?.record ?? UNREAD, (record) => record);
  return {
    mayDraw: (row, latest) => {
      if (access === undefined) return true;
      if (!latest && access.restricted(row.sourceId)) return false;
      if (access.standing({ sourceId: row.sourceId, under: heldUnderOf(row) }) === 'current') return true;
      return heldUnderOf(row) === undefined && access.record.getState().me !== undefined && access.tagsOf(row.sourceId) === undefined && access.offerable(row.sourceId);
    },
    reread: () => access?.reread(),
  };
}
