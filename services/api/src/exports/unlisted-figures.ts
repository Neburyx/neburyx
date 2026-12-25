import type { Count, GraphEdge } from '@neburyx/contracts';

/** A count with its value taken away: the number would tell of elements the person may not be shown. */
export const unknownCount = ({ scope }: Count): Count => ({ quality: 'unknown', scope });

/**
 * The relationships as a file or a pack made for a person a type is hidden from writes them: the members of an aggregate are elements it does not list, so their count is unknown. The not-yet-retrieved count of such a
 * person already is, as the coverage read answers it.
 */
export function withoutMemberCounts(edges: readonly GraphEdge[]): readonly GraphEdge[] {
  return edges.map((edge) => (edge.memberCount === undefined ? edge : { ...edge, memberCount: unknownCount(edge.memberCount) }));
}
