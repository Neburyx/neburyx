import { useEffect, useRef, useState } from 'react';
import type { MeResponse } from '@neburyx/contracts';
import { answeredData, retainedFailure, useReadMeWhenProvided, type ShellData } from '../shell/shell-data.js';
import type { ClientState } from '../state/client-state.js';
import { useClientStateWhenProvided } from '../state/context.js';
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
  /** Set on something asked for while its source gave no tag: it was stamped with none, so once one is given nothing can say it may be shown. */
  readonly unstamped?: true;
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

/** The person's record as read last: `me` is `undefined` before the first answer and where none is bound, `failed` says that the newest read of it did not answer. */
interface HeldRecord {
  readonly me: MeResponse | undefined;
  readonly failed: boolean;
}

export interface HeldAccess {
  readonly record: ReadableStore<HeldRecord>;
  standing(made: Made | undefined): Standing;
  /** Whether something listed from a source may be offered: not while the record cannot be read, nor while it lists the source with no tag. */
  offerable(sourceId: string): boolean;
  /** Whether the record, as read last, lists the source and gives it no tag for now. */
  untagged(sourceId: string | null): boolean;
  /** The tags the record gives a source now. */
  tagsOf(sourceId: string | null): HeldUnder | undefined;
  /** Reads the record again, for an answer that shows it is behind. */
  reread(): void;
}

interface Bound extends HeldAccess {
  follow(me: MeResponse, reread: () => void): void;
  lose(): void;
}

const holders = new WeakMap<ClientState, Bound>();

export const UNREAD: ReadableStore<HeldRecord> = readable(createStore<HeldRecord>({ me: undefined, failed: false }));

function create(): Bound {
  const record = createStore<HeldRecord>({ me: undefined, failed: false });
  let again: (() => void) | undefined;
  const listed = (sourceId: string | null): MeResponse['sources'][number] | undefined => record.getState().me?.sources.find((source) => source.sourceId === sourceId);
  const tagsOf = (sourceId: string | null): HeldUnder | undefined => heldUnderOf(listed(sourceId));
  // nothing is bound where nobody's record is read, and with no sign-in access never changes
  const unwatched = (): boolean => again === undefined || record.getState().me?.identityMode === 'none';
  return {
    record: readable(record),
    tagsOf,
    untagged: (sourceId) => !unwatched() && !record.getState().failed && listed(sourceId) !== undefined && tagsOf(sourceId) === undefined,
    offerable(sourceId) {
      return unwatched() || (!record.getState().failed && (listed(sourceId) === undefined || tagsOf(sourceId) !== undefined));
    },
    standing(made) {
      if (unwatched()) return 'current';
      const { me, failed } = record.getState();
      const under = made?.under;
      const now = tagsOf(made?.sourceId ?? null);
      if (me !== undefined && !failed && now !== undefined && made?.unstamped === true) return 'repointed';
      if (me === undefined || failed || now === undefined || under === undefined) return 'unchecked';
      if (under.identity !== now.identity) return 'repointed';
      return under.allowance === now.allowance ? 'current' : 'changed';
    },
    reread: () => again?.(),
    follow(me, reread) {
      again = reread;
      record.setState({ me, failed: false });
    },
    lose() {
      if (!record.getState().failed) record.setState({ ...record.getState(), failed: true });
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
 * The key under which a reader of something the server keeps is mounted: a change of the source's access drops what it shows and it is read again. While the record gives no tag the last known one stays, so that nothing on screen goes.
 */
export function useAccessKey(state: ClientState, sourceId: string | null): string {
  const access = heldAccessOf(state);
  const key = useStoreSelector(access.record, () => tagsKeyOf(access.tagsOf(sourceId)));
  const last = useRef(key);
  if (key !== undefined) last.current = key;
  return last.current ?? '';
}

/** What something asked for now is made under: the tags the record gives its source at this moment. */
export function askedNow(state: ClientState, sourceId: string | null): Made {
  const under = heldAccessOf(state).tagsOf(sourceId);
  return { sourceId, under };
}

/** As `askedNow`, for something that is dropped rather than kept where it was asked for with no tag: it can be asked for again. */
export function askedOnce(state: ClientState, sourceId: string | null): Made {
  const made = askedNow(state, sourceId);
  return made.under === undefined ? { ...made, unstamped: true } : made;
}

/**
 * Whether what is on screen stays there while its source gives no tag for now: it was drawn before the tag went, and nothing of it has arrived since. Something shown again, or arriving meanwhile, waits.
 */
export function useStaysOnScreen(state: ClientState | undefined, made: Made | undefined, standing: Standing | 'checking', items: readonly object[]): boolean {
  const access = state === undefined ? undefined : heldAccessOf(state);
  const untagged = useStoreSelector(access?.record ?? UNREAD, () => access?.untagged(made?.sourceId ?? null) ?? false);
  // what was on screen at the last drawing under access that could be compared
  const drawn = useRef<readonly object[]>([]);
  const stays = untagged && standing === 'unchecked' && items.length > 0 && items.every((item) => drawn.current.includes(item));
  useEffect(() => {
    if (standing === 'current') drawn.current = items;
  });
  return stays;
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
