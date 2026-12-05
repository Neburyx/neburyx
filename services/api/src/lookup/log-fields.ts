import type { LookupRegistry } from './registry.js';

export function lookupLogFields(registry: LookupRegistry): { readonly destinations: number; readonly ids: readonly string[] } {
  const all = registry.destinations();
  return { destinations: all.length, ids: all.map((destination) => destination.id) };
}

export const privateAddressIds = (registry: LookupRegistry): readonly string[] => registry.destinations().filter((destination) => destination.allowPrivateAddress).map((destination) => destination.id);
