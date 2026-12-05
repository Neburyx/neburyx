import type { LookupRegistry } from './registry.js';

/** What the start-up line says of the destinations: their number and IDs, never a URL, field or credential. */
export function lookupLogFields(registry: LookupRegistry): { readonly destinations: number; readonly ids: readonly string[] } {
  const all = registry.destinations();
  return { destinations: all.length, ids: all.map((destination) => destination.id) };
}

/** The IDs of the destinations that allow a private address: each is warned about at start, by ID alone. */
export const privateAddressIds = (registry: LookupRegistry): readonly string[] => registry.destinations().filter((destination) => destination.allowPrivateAddress).map((destination) => destination.id);
