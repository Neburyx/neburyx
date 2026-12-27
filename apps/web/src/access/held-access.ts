import { useEffect, useRef, useState } from 'react';
import type { MeResponse } from '@neburyx/contracts';
import { answeredData, readMeNow, retainedFailure, useReadMeWhenProvided, type ShellData } from '../shell/shell-data.js';
import type { ClientState } from '../state/client-state.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { useStoreSelector, type ReadableStore } from '../state/store.js';
import { askedNow, heldAccessOf, heldUnderOf, isOutOfDate, tagsKeyOf, UNREAD, type Bound, type Standing } from './held-record.js';
import type { HeldUnder, Made } from './held-made.js';

export { askedOnce, heldAccessOf, heldUnderOf, isOutOfDate, markUntagged, tagsKeyOf, UNREAD, type HeldAccess, type Standing } from './held-record.js';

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
  const standing = read === 'checking' ? 'checking' : read === 'failed' ? 'unchecked' : access.standing(made);
  return { standing, again: () => setRead(readMe === undefined ? 'read' : 'checking') };
}

/**
 * What is on screen stays there while its source gives no tag for now. `kept` says of an item that it was on screen at the last drawing, and `drew` takes what this one draws: something taken off the screen, shown again or arriving meanwhile waits.
 */
export function useStaysOnScreen(state: ClientState | undefined, made: Made | undefined, standing: Standing | 'checking'): { kept(item: object | undefined): boolean; drew(items: readonly (object | undefined)[]): void } {
  const access = state === undefined ? undefined : heldAccessOf(state);
  const untagged = useStoreSelector(access?.record ?? UNREAD, () => access?.untagged(made?.sourceId ?? null) ?? false);
  const onScreen = useRef<ReadonlySet<object>>(new Set());
  const drawing = new Set<object>();
  useEffect(() => {
    onScreen.current = drawing;
  });
  return {
    kept: (item) => untagged && standing === 'unchecked' && item !== undefined && onScreen.current.has(item),
    drew: (items) => {
      for (const item of items) if (item !== undefined) drawing.add(item);
    },
  };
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
