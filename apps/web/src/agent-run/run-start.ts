import { AGENT_RUN_SELECTION_MAX, readViewKeys } from '@neburyx/contracts';

/** Where a run starts from: the selection, else what the canvas shows. */
export type StartOrigin = 'selection' | 'loaded';

/** What Start will send, before it is pressed: the keys in canvas order, how many of them could be sent, and whether there were more than one run takes. */
export type StartSource =
  | { readonly kind: 'nothing-loaded' }
  | { readonly kind: 'nothing-sendable'; readonly origin: StartOrigin; readonly selected: number }
  | { readonly kind: 'ready'; readonly origin: StartOrigin; readonly keys: readonly string[]; readonly sendable: number };

/** A key the run can take: an entity or a stored or aggregated relationship of the source; a derived relationship's key does not name the version of its rule. */
function isSendable(key: string, sourceId: string): boolean {
  const read = readViewKeys([key], sourceId);
  return read.ok && read.refs.derived.length === 0;
}

/**
 * What a run starts from: the selected elements, else the elements the canvas shows, both in the canvas's order, each once, without what a run cannot take, cut at the most one run takes.
 * `drawn` is every key the canvas shows, in its order; `selected` the keys selected.
 */
export function startSourceOf(drawn: readonly string[], selected: ReadonlySet<string>, sourceId: string): StartSource {
  if (drawn.length === 0) return { kind: 'nothing-loaded' };
  const chosen = drawn.filter((key) => selected.has(key));
  const origin: StartOrigin = chosen.length > 0 ? 'selection' : 'loaded';
  const offered = [...new Set(origin === 'selection' ? chosen : drawn)];
  const sendable = offered.filter((key) => isSendable(key, sourceId));
  if (sendable.length === 0) return { kind: 'nothing-sendable', origin, selected: origin === 'selection' ? offered.length : 0 };
  return { kind: 'ready', origin, keys: sendable.slice(0, AGENT_RUN_SELECTION_MAX), sendable: sendable.length };
}
