import type { AnalysisRoles } from '@neburyx/contracts';

/** Which of the four starter analysis tools a source may be offered, from the roles its mapping declares and from nothing else: no property name, no type name. */
export interface AnalysisOffer {
  readonly find_cycles: boolean;
  readonly rank_and_group: boolean;
  readonly flow_summary: boolean;
  readonly shared_identifiers: boolean;
}

/**
 * The shape tools read the projection's shape and need no role. `flow_summary` needs a link that carries a value and has a time, because both of its signals skip a link with no time; a link through an intermediary counts when the mapping gives it a time, because the projection gives a complete intermediary link the value role whether or not the mapping names an amount property.
 * `shared_identifiers` needs an identifier type and an actor type. With no roles given (the seam member is absent) only the shape tools are offered.
 */
export function analysisOffer(roles: AnalysisRoles | undefined): AnalysisOffer {
  const timedValue = roles !== undefined && (roles.relationships.some((relationship) => relationship.hasTime) || roles.intermediaries.some((role) => role.hasTime));
  const identified = roles !== undefined && roles.identifiers.length > 0 && roles.actors.length > 0;
  return { find_cycles: true, rank_and_group: true, flow_summary: timedValue, shared_identifiers: identified };
}
