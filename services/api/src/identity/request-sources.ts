import type { Principal } from '../seams/seams.js';

const asked = new WeakMap<Principal, Map<string, string>>();

/** Keeps a source the person of a request was let at, with the action it was first asked under, so that a source lost since is told from other changed access. */
export function noteSourceOf(principal: Principal, sourceId: string, action: string): void {
  const held = asked.get(principal) ?? new Map<string, string>();
  if (!held.has(sourceId)) held.set(sourceId, action);
  asked.set(principal, held);
}

export const sourcesOf = (principal: Principal): ReadonlyMap<string, string> => asked.get(principal) ?? new Map<string, string>();
