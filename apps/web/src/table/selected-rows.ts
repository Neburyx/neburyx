import type { EntityRow, RelationshipRow } from './row-model.js';

/** What each listed item is called when it is said aloud: an entity by its title, a relationship as its row is named. A masked title is its mask. */
export function rowNames(entities: readonly EntityRow[], relationships: readonly RelationshipRow[]): ReadonlyMap<string, string> {
  return new Map([
    ...entities.map((row): [string, string] => [row.key, row.title.text]),
    ...relationships.map((row): [string, string] => [row.key, relationshipName(row)]),
  ]);
}

export const relationshipName = (row: RelationshipRow): string => `${row.name} from ${row.from.text} to ${row.to.text}`;

export const sameMembers = (one: ReadonlySet<string>, other: ReadonlySet<string>): boolean => one.size === other.size && [...one].every((key) => other.has(key));

/** The selected items that have no row among `listed`. */
export function notListed(selection: ReadonlySet<string>, listed: readonly { readonly key: string }[]): number {
  return selection.size - listed.filter((row) => selection.has(row.key)).length;
}
