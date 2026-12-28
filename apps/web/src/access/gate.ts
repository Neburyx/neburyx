import type { ElementRefs } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { workspaceOf } from '../state/investigation-state.js';
import { checkRefs } from './check-refs.js';
import { heldAccessOf, heldUnderOf, isOutOfDate, type Standing } from './held-record.js';
import type { Made, OutOfDate } from './held-made.js';

/** Why something held may not be drawn or used: not checkable for now (it is kept), or never again. */
export type Withheld = 'unchecked' | OutOfDate;

/** What a result names, read by reference before it is used again where a type is restricted for the person. */
export interface NamedRefs {
  readonly refs: ElementRefs;
  readonly mask: boolean;
}

declare const CONTENT: unique symbol;

/** An answer from a source. Nothing of it can be read from here: `useDisplay` says what may be drawn and `useIn` what may be done with it. */
export interface Held<C> {
  readonly sourceId: string | null;
  readonly [CONTENT]?: C;
}

interface Entry {
  content: unknown;
  readonly made: Made;
  readonly named: NamedRefs | undefined;
  /** Not yet drawn, and put where it was asked from while that was on screen: its own reply is the check. */
  fresh: boolean;
  dropped: OutOfDate | undefined;
}

const ENTRIES = new WeakMap<object, Entry>();

/** The tags of the reply that made it; a reply without them is never given those of a later reading. */
export const madeBy = (sourceId: string | null, reply: object): Made => ({ sourceId, under: heldUnderOf(reply) });

export function hold<C>(made: Made, content: C, { named, fresh = false }: { readonly named?: NamedRefs | undefined; readonly fresh?: boolean } = {}): Held<C> {
  const held: Held<C> = Object.freeze({ sourceId: made.sourceId });
  ENTRIES.set(held, { content, made, named, fresh, dropped: undefined });
  return held;
}

const entryOf = (held: object): Entry => {
  const entry = ENTRIES.get(held);
  if (entry === undefined) throw new Error('not held');
  return entry;
};

export const madeOf = (held: Held<unknown>): Made => entryOf(held).made;
export const droppedOf = (held: Held<unknown>): OutOfDate | undefined => entryOf(held).dropped;
export const isFresh = (held: Held<unknown>): boolean => entryOf(held).fresh;

export function drawn(held: Held<unknown>): void {
  entryOf(held).fresh = false;
}

export const namedOf = (held: Held<unknown>): NamedRefs | undefined => entryOf(held).named;

/** For the adapters of this folder only. */
export const contentOf = <C>(held: Held<C>): C | undefined => entryOf(held).content as C | undefined;

export function dropContent(held: Held<unknown>, why: OutOfDate): void {
  const entry = entryOf(held);
  entry.content = undefined;
  entry.dropped = why;
}

export interface Judged {
  readonly withheld: Withheld | undefined;
  /** It was read again by reference for this judgment: no figure of it is drawn. */
  readonly checked: boolean;
}

/** As the record is now, without reading it: what a listener or a render uses. */
export function standingOf(state: ClientState, made: Made, options?: { readonly settled?: boolean }): Exclude<Standing, 'current'> | undefined {
  const standing = heldAccessOf(state).standing(made, options);
  return standing === 'current' ? undefined : standing;
}

const PASSED: Judged = { withheld: undefined, checked: false };

/** Why something that just arrived may not be kept: it names other access than the record, read once more, gives. */
export async function readIfBehind(state: ClientState | undefined, client: ApiClient, ...made: readonly Made[]): Promise<OutOfDate | undefined> {
  if (state === undefined) return undefined;
  for (const one of made) {
    const standing = standingOf(state, one);
    if (standing === undefined || !isOutOfDate(standing)) continue;
    const { withheld } = await judge(state, client, one, undefined);
    if (withheld !== undefined && isOutOfDate(withheld)) return withheld;
  }
  return undefined;
}

/**
 * Reads the record again and, where a type is restricted for the person, everything named, and says whether what was made so may be used now.
 * `arrived` is for what has just come back from the server: its answer to this request is the check by reference.
 */
export async function judge(state: ClientState, client: ApiClient | undefined, made: Made, named: NamedRefs | undefined, { arrived = false } = {}): Promise<Judged> {
  const access = heldAccessOf(state);
  if (!access.watched()) return PASSED;
  // one whole retry where the access moves under the reads
  for (let round = 0; round < 2; round += 1) {
    const me = await access.read();
    if (!me.ok) return { withheld: 'unchecked', checked: false };
    const standing = standingOf(state, made);
    if (standing !== undefined) return { withheld: standing, checked: false };
    if (arrived || !access.restricted(made.sourceId)) return PASSED;
    if (named === undefined || made.sourceId === null) return { withheld: 'unresolved', checked: false };
    if (client === undefined) return { withheld: 'unchecked', checked: false };
    const tag = me.value.sources.find((source) => source.sourceId === made.sourceId)?.access;
    const outcome = await checkRefs(client, { sourceId: made.sourceId, mask: named.mask, refs: named.refs, access: tag });
    if (outcome === 'moved') continue;
    if (outcome !== 'passed') return { withheld: outcome === 'unresolved' ? 'unresolved' : 'unchecked', checked: false };
    const since = standingOf(state, made);
    return since === undefined ? { withheld: undefined, checked: true } : { withheld: since, checked: false };
  }
  return { withheld: 'unchecked', checked: false };
}

/** Marks where a press was made, and says later whether the person is still there: the same workspace, source and, unless `masked` is false, mask. */
export function pressedHere(state: ClientState, { masked = true } = {}): () => boolean {
  const where = (): string => {
    const investigation = state.investigation.getState();
    return JSON.stringify([workspaceOf(investigation), investigation.sourceId, masked && state.mask.getState()]);
  };
  const pressed = where();
  return () => where() === pressed;
}

/** Does something with what is held, only after judging it now and only where the person still is where they pressed; `effect` is the last thing to run before the side effect. */
export async function useIn<C, T>(state: ClientState, client: ApiClient | undefined, held: Held<C>, effect: (content: C) => T): Promise<{ readonly done: true; readonly value: T } | { readonly done: false; readonly withheld: Withheld }> {
  const entry = entryOf(held);
  if (entry.dropped !== undefined) return { done: false, withheld: entry.dropped };
  const here = pressedHere(state);
  const { withheld } = await judge(state, client, entry.made, entry.named);
  if (entry.dropped !== undefined) return { done: false, withheld: entry.dropped };
  if (withheld !== undefined) {
    if (withheld !== 'unchecked') dropContent(held, withheld);
    return { done: false, withheld };
  }
  return here() ? { done: true, value: effect(entry.content as C) } : { done: false, withheld: 'unchecked' };
}

/** `useIn` for a press that draws nothing itself: run at once where nobody's record is read; `refused` is told where it may not be used. */
export function useAtOnce<C>(state: ClientState, client: ApiClient | undefined, held: Held<C>, effect: (content: C) => void, refused: () => void): void {
  if (!heldAccessOf(state).watched()) {
    const content = contentOf(held);
    if (content !== undefined) effect(content);
    return;
  }
  const here = pressedHere(state);
  void useIn(state, client, held, effect).then((done) => {
    // a refusal is told only to who pressed, where they pressed
    if (!done.done && here()) refused();
  });
}
