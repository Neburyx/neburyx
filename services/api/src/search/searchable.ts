import type { SourceModel } from '../mapping/model.js';

/** The properties the mapping makes searchable for one entity type: the `search` list serves the exact group and the `reference` list the related group. */
export interface SearchableType {
  readonly entityType: string;
  readonly label: string;
  readonly exact: readonly string[];
  readonly related: readonly string[];
}

/** The searchable properties of each entity type that has any, in the mapping's order, except the `pii` ones while the request asks for masking: a masked property is not searched, so neither a search nor a list can confirm a hidden value. */
export function searchableOf(source: SourceModel, mask: boolean): SearchableType[] {
  const visible = (entity: SourceModel['entities'][number], properties: readonly string[]): string[] => properties.filter((property) => !(mask && entity.pii.includes(property)));
  return source.entities.flatMap((entity) => {
    const exact = visible(entity, entity.search);
    const related = visible(entity, entity.reference);
    return exact.length === 0 && related.length === 0 ? [] : [{ entityType: entity.type, label: entity.label, exact, related }];
  });
}
