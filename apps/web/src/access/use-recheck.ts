import { useEffect, useRef, useState } from 'react';
import type { ElementRefs } from '@neburyx/contracts';
import { useApiClientWhenProvided } from '../api/client-context.js';
import { useReadMeWhenProvided } from '../shell/shell-data.js';
import type { ClientState } from '../state/client-state.js';
import { useStoreSelector } from '../state/store.js';
import { checkRefs } from './check-refs.js';
import { heldAccessOf, heldUnderOf, UNREAD, type Standing } from './held-access.js';
import type { Made } from './held-made.js';

/**
 * `unneeded`: it may be drawn as it arrived. `checking`: not drawn yet. `passed`: drawn without the figures and the sentences that cannot be checked. `failed`: not drawn, and `again` asks once more.
 */
export type Recheck = 'unneeded' | 'checking' | 'passed' | 'failed';

export interface HeldResult {
  /** The result as it arrived; the same object for as long as it is held. */
  readonly result: object | undefined;
  readonly made: Made | undefined;
  readonly standing: Standing | 'checking';
  readonly mask: boolean;
  /** It is on screen already and stays there while its source gives no tag: nothing is judged again. */
  readonly stays?: boolean;
  /** It is held and not on screen, as a card left for another is. */
  readonly hidden?: boolean;
  /** It is kept by what stays mounted above: one already there as this is mounted is being shown again, or came while nothing showed it. */
  readonly storedAbove?: boolean;
  /** Nothing it holds can be read by reference, so where it would be checked it is dropped. */
  readonly uncheckable?: boolean;
  /** What it cites and names. */
  refs(): ElementRefs;
  /** Takes it from the page: something it names is not there for this person. */
  drop(): void;
}

/** Whether a type is restricted for the person on the source; a source that gives no tag for now is not judged. */
export const useRestricted = (state: ClientState | undefined, sourceId: string | null | undefined): boolean =>
  useStoreSelector(state === undefined ? UNREAD : heldAccessOf(state).record, ({ me }) => me?.sources.some((source) => source.sourceId === sourceId && (source as { readonly reusable?: boolean }).reusable === false && heldUnderOf(source) !== undefined) ?? false);

/** The results that have been on screen, so that one that arrived where nothing showed it is drawn as it came. */
const DRAWN = new WeakSet<object>();

/**
 * Where a type is restricted for the person, a node can gain a hidden label without any tag changing, so what is shown again is first read by reference: a result that was on screen before the panel was mounted, that was left and is back, or that could not be checked for a while.
 */
export function useRecheck(state: ClientState | undefined, held: HeldResult): { readonly recheck: Recheck; readonly again: () => void } {
  const access = state === undefined ? undefined : heldAccessOf(state);
  const client = useApiClientWhenProvided();
  const readMe = useReadMeWhenProvided();
  const { result, made, standing, stays = false, hidden = false } = held;
  const [seen] = useState(() => new WeakSet<object>(result !== undefined && (held.storedAbove === true || DRAWN.has(result)) ? [result] : []));
  const last = useRef(result);
  if (last.current !== result) {
    if (result !== undefined && DRAWN.has(result)) seen.add(result);
    last.current = result;
  }
  if (result !== undefined && !stays && (standing === 'unchecked' || hidden)) seen.add(result);
  const restricted = useRestricted(state, made?.sourceId);
  const [verdict, setVerdict] = useState<{ readonly result: object; readonly passed: boolean } | undefined>(undefined);
  // while it is not on screen, or may not be, what was judged before counts for nothing
  const away = !stays && (standing !== 'current' || hidden);
  if (away && verdict !== undefined) setVerdict(undefined);
  const latest = useRef(held);
  latest.current = held;
  const needed = result !== undefined && restricted && seen.has(result);
  const recheck: Recheck = !needed ? 'unneeded' : verdict?.result !== result || away ? 'checking' : verdict.passed ? 'passed' : 'failed';
  const due = needed && !away && !stays && verdict?.result !== result;
  const shown = useRef(recheck);
  if (!stays) shown.current = recheck;

  useEffect(() => {
    if (result !== undefined && !away && !stays && (recheck === 'unneeded' || recheck === 'passed')) DRAWN.add(result);
  });

  useEffect(() => {
    if (!due || result === undefined) return undefined;
    if (latest.current.uncheckable === true) {
      latest.current.drop();
      return undefined;
    }
    if (client === undefined || readMe === undefined || access === undefined) return undefined;
    let live = true;
    const run = async (): Promise<void> => {
      // the reads of one check must be under the access the record gives now; after one change it is read and checked once more
      for (let round = 0; round < 2; round += 1) {
        const me = await readMe();
        const { made: under, mask, refs } = latest.current;
        if (!live) return;
        const sourceId = under?.sourceId ?? null;
        // under another access, or unreadable: what the record now says is applied where the result is held
        if (access.standing(under) !== 'current') return;
        if (!me.ok || sourceId === null) break;
        const outcome = await checkRefs(client, { sourceId, mask, refs: refs(), access: me.value.sources.find((source) => source.sourceId === sourceId)?.access });
        if (!live) return;
        if (outcome === 'unresolved') {
          latest.current.drop();
          return;
        }
        if (outcome === 'passed') {
          setVerdict({ result, passed: true });
          return;
        }
        if (outcome === 'failed') break;
      }
      setVerdict({ result, passed: false });
    };
    void run();
    return () => {
      live = false;
    };
  }, [due, result]);

  return {
    recheck: stays ? shown.current : recheck,
    again: () => {
      setVerdict(undefined);
      access?.reread();
    },
  };
}
