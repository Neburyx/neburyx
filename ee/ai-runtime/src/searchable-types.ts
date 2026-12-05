import type { AskSearchableType } from '@neburyx/contracts';
import type { GateClient } from './gate-client.js';

/**
 * The properties the mapping makes searchable for the bound source, as the gate of the core gives them for this caller and mask (a personal-data property is left out while masked, by the core): names of the mapping only. An edition
 * with no such capability, a refusal and a failed read all give none, and a tool built from none is not offered, so nothing is searchable by a guess.
 */
export async function searchableTypesOf(gate: GateClient, scope: { readonly sourceId: string; readonly mask: boolean }): Promise<readonly AskSearchableType[]> {
  const { runner } = gate;
  if (runner === undefined) return [];
  try {
    const { searchableProperties } = runner({ sourceId: scope.sourceId, mask: scope.mask });
    if (searchableProperties === undefined) return [];
    const answered = await searchableProperties();
    return answered.status === 'ok' ? answered.types : [];
  } catch {
    return [];
  }
}
