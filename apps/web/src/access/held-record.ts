import type { MeResponse } from '@neburyx/contracts';
import type { ApiResult } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { createStore, readable, type ReadableStore } from '../state/store.js';
import type { HeldUnder, Made } from './held-made.js';

/** The tags an answer, or a source of `/v1/me`, carries. */
export function heldUnderOf(carrier: object | undefined): HeldUnder | undefined {
  const { allowanceTag, sourceTag } = (carrier ?? {}) as { readonly allowanceTag?: string; readonly sourceTag?: string };
  return allowanceTag === undefined || sourceTag === undefined ? undefined : { allowance: allowanceTag, identity: sourceTag };
}

/** A source's tags as one key; none while the record gives none. */
export const tagsKeyOf = (under: HeldUnder | undefined): string | undefined => (under === undefined ? undefined : `${under.identity} ${under.allowance}`);

/** How something held stands: made under today's access, under another, against another source, never to be compared (`unresolved`), or not known for now. */
export type Standing = 'current' | 'changed' | 'repointed' | 'unresolved' | 'unchecked';

/** Whether a reading of the record lists the source with no access to compare, which is how it shows that the server could decide none. */
export const listsNoAccess = (me: MeResponse, sourceId: string): boolean => me.sources.some((source) => source.sourceId === sourceId && source.access === undefined);

/** Whether a standing says that what was made may no longer be shown at all. */
export const isOutOfDate = (standing: Standing | 'checking'): standing is 'changed' | 'repointed' | 'unresolved' => standing === 'changed' || standing === 'repointed' || standing === 'unresolved';

/** The person's record as read last: `me` is `undefined` before the first answer and where none is bound, `failed` says that the newest read of it did not answer. */
export interface HeldRecord {
  readonly me: MeResponse | undefined;
  readonly failed: boolean;
  /** Sources a request was just refused as unavailable for, while the record is read to say how they stand. */
  readonly checking?: ReadonlySet<string>;
}

export interface HeldAccess {
  readonly record: ReadableStore<HeldRecord>;
  standing(made: Made | undefined, options?: { readonly settled?: boolean }): Standing;
  /** Whether something listed from a source may be offered: not while the record cannot be read, nor while it lists the source with no tag. */
  offerable(sourceId: string): boolean;
  /** Whether the record, as read last, lists the source and gives it no tag for now. */
  untagged(sourceId: string | null): boolean;
  /** The tags the record gives a source now. */
  tagsOf(sourceId: string | null): HeldUnder | undefined;
  /** The access tag the record gives a source now: what reads of it are made under. */
  accessOf(sourceId: string | null): string | undefined;
  /** Reads the record again, for an answer that shows it is behind. */
  reread(): void;
  /** Reads the record at once for a source a request was refused as unavailable for: nothing of it is drawn until that read has answered. */
  recheck(sourceId: string | null): void;
  /** Whether that read is out. What asks a source again on a change of its standing waits it out as a check, or it would ask a source that refuses without end. */
  pausing(sourceId: string | null): boolean;
  /** Whether there is a record to judge by: not where nobody's is read, and not with no sign-in, where access never changes. */
  watched(): boolean;
  /** Reads the record now and answers once it is here. */
  read(): Promise<ApiResult<MeResponse>>;
  /** Whether a type is restricted for the person on the source. */
  restricted(sourceId: string | null): boolean;
}

export interface Bound extends HeldAccess {
  bind(read: () => Promise<ApiResult<MeResponse>>): void;
  follow(me: MeResponse, reread: () => void): void;
  lose(): void;
}

const holders = new WeakMap<ClientState, Bound>();

export const UNREAD: ReadableStore<HeldRecord> = readable(createStore<HeldRecord>({ me: undefined, failed: false }));

function create(): Bound {
  const record = createStore<HeldRecord>({ me: undefined, failed: false });
  let again: (() => void) | undefined;
  let readNow: (() => Promise<ApiResult<MeResponse>>) | undefined;
  const listed = (sourceId: string | null): MeResponse['sources'][number] | undefined => record.getState().me?.sources.find((source) => source.sourceId === sourceId);
  const tagsOf = (sourceId: string | null): HeldUnder | undefined => heldUnderOf(listed(sourceId));
  // nothing is bound where nobody's record is read, and with no sign-in access never changes
  const unwatched = (): boolean => (again === undefined && readNow === undefined) || record.getState().me?.identityMode === 'none';
  const checking = (sourceId: string | null): boolean => sourceId !== null && record.getState().checking?.has(sourceId) === true;
  const mark = (sourceId: string, on: boolean): void => {
    const marked = new Set(record.getState().checking);
    if (on) marked.add(sourceId);
    else marked.delete(sourceId);
    record.setState({ ...record.getState(), checking: marked });
  };
  return {
    record: readable(record),
    tagsOf,
    accessOf: (sourceId) => listed(sourceId)?.access,
    untagged: (sourceId) => !unwatched() && !record.getState().failed && listed(sourceId) !== undefined && tagsOf(sourceId) === undefined,
    offerable(sourceId) {
      return unwatched() || (!record.getState().failed && !checking(sourceId) && (listed(sourceId) === undefined || tagsOf(sourceId) !== undefined));
    },
    standing(made, { settled = false } = {}) {
      if (unwatched()) return 'current';
      if (!settled && checking(made?.sourceId ?? null)) return 'unchecked';
      const { me, failed } = record.getState();
      const under = made?.under;
      // before the first answer only what names an access is known to be of a signed-in person: where people sign in, the client sends no read until it has one
      if (me === undefined && under === undefined) return 'current';
      const now = tagsOf(made?.sourceId ?? null);
      if (me !== undefined && !failed && now !== undefined && made?.unstamped === true) return 'unresolved';
      if (me === undefined || failed || now === undefined || under === undefined) return 'unchecked';
      if (under.identity !== now.identity) return 'repointed';
      return under.allowance === now.allowance ? 'current' : 'changed';
    },
    reread: () => again?.(),
    pausing: checking,
    recheck(sourceId) {
      // one read answers every refusal that arrives while it is out
      if (sourceId === null || readNow === undefined || unwatched() || checking(sourceId)) return;
      mark(sourceId, true);
      void readNow().then(() => mark(sourceId, false));
    },
    watched: () => readNow !== undefined && record.getState().me?.identityMode !== 'none',
    read: () => readNow?.() ?? Promise.resolve({ ok: false, failure: { code: 'UNEXPECTED_FAILURE' } }),
    restricted(sourceId) {
      const source = listed(sourceId) as { readonly reusable?: boolean } | undefined;
      return source?.reusable === false && heldUnderOf(source) !== undefined;
    },
    bind(read) {
      readNow = read;
    },
    follow(me, reread) {
      again = reread;
      record.setState({ ...record.getState(), me, failed: false });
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

/** What something asked for now is made under: the tags the record gives its source at this moment. */
export function askedNow(state: ClientState, sourceId: string | null): Made {
  const under = heldAccessOf(state).tagsOf(sourceId);
  return { sourceId, under };
}

/** Marks something that names no access as never to be compared: it is dropped once its source has a tag, as it can be asked for again. */
export const markUntagged = (made: Made): Made => (made.under === undefined ? { ...made, unstamped: true } : made);

/** As `askedNow`, for something that is dropped rather than kept where it was asked for with no tag: it can be asked for again. */
export function askedOnce(state: ClientState, sourceId: string | null): Made {
  return markUntagged(askedNow(state, sourceId));
}
