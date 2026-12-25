import { useEffect, useRef, useState } from 'react';
import type { MeResponse } from '@neburyx/contracts';
import { answeredData, useReadMeWhenProvided, type ShellData } from '../shell/shell-data.js';
import type { ClientState } from '../state/client-state.js';
import { createStore, readable, useStoreSelector, type ReadableStore } from '../state/store.js';

/** What a source allowed the person when something was made, and which source it was: opaque tags, compared and never read. */
export interface HeldUnder {
  readonly allowance: string;
  readonly identity: string;
}

/** The source something was made from, and the tags it was made under. */
export interface Made {
  readonly sourceId: string | null;
  readonly under: HeldUnder | undefined;
}

/** The tags an answer, or a source of `/v1/me`, carries. */
export function heldUnderOf(carrier: object | undefined): HeldUnder | undefined {
  const { allowanceTag, sourceTag } = (carrier ?? {}) as { readonly allowanceTag?: string; readonly sourceTag?: string };
  return allowanceTag === undefined || sourceTag === undefined ? undefined : { allowance: allowanceTag, identity: sourceTag };
}

/** A source's tags as one key; none while the record gives none. */
export const tagsKeyOf = (under: HeldUnder | undefined): string | undefined => (under === undefined ? undefined : `${under.identity} ${under.allowance}`);

/** How something held stands: made under today's access, under another, against another source, or not known. */
export type Standing = 'current' | 'changed' | 'repointed' | 'unchecked';

/** Whether a standing says that what was made may no longer be shown at all. */
export const isOutOfDate = (standing: Standing | 'checking'): standing is 'changed' | 'repointed' => standing === 'changed' || standing === 'repointed';

export interface HeldAccess {
  /** The person's record as read last; `undefined` before the first answer, and where none is bound. */
  readonly record: ReadableStore<MeResponse | undefined>;
  standing(made: Made | undefined): Standing;
  /** The tags the record gives a source now. */
  tagsOf(sourceId: string | null): HeldUnder | undefined;
  /** Reads the record again, for an answer that shows it is behind. */
  reread(): void;
}

interface Bound extends HeldAccess {
  follow(me: MeResponse, reread: () => void): void;
}

const holders = new WeakMap<ClientState, Bound>();

function create(): Bound {
  const record = createStore<MeResponse | undefined>(undefined);
  let again: (() => void) | undefined;
  const tagsOf = (sourceId: string | null): HeldUnder | undefined => heldUnderOf(record.getState()?.sources.find((source) => source.sourceId === sourceId));
  return {
    record: readable(record),
    tagsOf,
    standing(made) {
      const me = record.getState();
      // nothing is bound where nobody's record is read, and with no sign-in access never changes
      if (again === undefined || me?.identityMode === 'none') return 'current';
      const under = made?.under;
      const now = tagsOf(made?.sourceId ?? null);
      if (me === undefined || now === undefined || under === undefined) return 'unchecked';
      if (under.identity !== now.identity) return 'repointed';
      return under.allowance === now.allowance ? 'current' : 'changed';
    },
    reread: () => again?.(),
    follow(me, reread) {
      again = reread;
      record.setState(me);
    },
  };
}

export function heldAccessOf(state: ClientState): HeldAccess {
  let held = holders.get(state);
  if (held === undefined) {
    held = create();
    holders.set(state, held);
  }
  return held;
}

/** Gives the holders of results each reading of the person's record. */
export function bindHeldAccess(state: ClientState, shell: ReadableStore<ShellData>): void {
  const held = heldAccessOf(state) as Bound;
  let followed: MeResponse | undefined;
  const check = (): void => {
    const me = answeredData(shell.getState().me);
    if (me === undefined || me === followed) return;
    followed = me;
    held.follow(me, () => shell.getState().reloadMe());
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
  const me = useStoreSelector(access.record, (record) => record);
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
 * The key under which a reader of something the server keeps is mounted: a change of the source's access drops what it shows and it is read again. While the record gives no tag the last known one stays, so that nothing on screen goes.
 */
export function useAccessKey(state: ClientState, sourceId: string | null): string {
  const access = heldAccessOf(state);
  const key = useStoreSelector(access.record, () => tagsKeyOf(access.tagsOf(sourceId)));
  const last = useRef(key);
  if (key !== undefined) last.current = key;
  return last.current ?? '';
}
