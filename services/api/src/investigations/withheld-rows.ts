import type { WithheldRows } from '../db/investigations-repository.js';
import { isKeyed, type MappingModel } from '../mapping/model.js';
import { identityHashOf } from '../registry/identity-hash.js';
import type { Principal } from '../seams/seams.js';

/**
 * Which of a person's saved work is listed without what would say something of its source: the generated title, and where a list holds them the starting entity and the counts. It is that of a source
 * something of which is hidden from the person, and, for a signed-in person, of one removed or re-pointed since. `rows` says it to a query, `withholds` of one row. `rows` also names the types whose ID is
 * personal data now, so that a search of any list matches what a row of one shows and not a value its stored title still holds.
 */
export function withheldOf(mapping: MappingModel, principal: Principal, access: { readonly sourceIds: readonly string[]; restrictedOn(sourceId: string): boolean }) {
  const restricted = access.sourceIds.filter((id) => access.restrictedOn(id));
  const current = principal.grantsVersion === undefined ? undefined : mapping.sources.map((source) => ({ sourceId: source.id, identityHash: identityHashOf(source) }));
  const keyed = mapping.sources.flatMap((source) => source.entities.filter(isKeyed).map((type) => ({ sourceId: source.id, entityType: type.type, name: type.display.name ?? type.label })));
  const rows: WithheldRows = { sourceIds: restricted, keyed, ...(current === undefined ? {} : { current }) };
  const withholds = (row: { readonly sourceId: string; readonly sourceIdentityHash: string }): boolean =>
    restricted.includes(row.sourceId) || (current !== undefined && !current.some((each) => each.sourceId === row.sourceId && each.identityHash === row.sourceIdentityHash));
  return { rows, withholds };
}
