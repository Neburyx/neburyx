/** What a recorded request is, by its route in the API contract (`packages/contracts/openapi.json`). */
export type RequestClass = 'source read' | 'profile read' | 'draft write' | 'other';

export interface Recorded {
  readonly method: string;
  /** The contract's route the path matched, such as `/v1/entities/{sourceId}/{entityType}/{stableId}`. */
  readonly route: string;
  /** The path with its query parameters, sorted, so that two reads that differ only in a parameter (the mask flag, say) are told apart. */
  readonly path: string;
  /** The body, which names the items a read is for. */
  readonly body: string;
  readonly kind: RequestClass;
}

/**
 * What two ways of doing one thing must ask alike: each request's method, path with its parameters and body, sorted, since reads sent together may arrive in any order.
 * Each way starts from an investigation of its own, so that investigation's id, and only it, is written as `:investigation`; every source, entity, relationship and
 * evidence identifier stays as it was asked, a UUID-valued one included.
 */
export function asked(recorded: readonly Recorded[], investigationId: string): readonly string[] {
  if (investigationId === '') throw new Error('NO_INVESTIGATION_ID');
  return recorded
    .filter((entry) => entry.kind !== 'draft write')
    .map((entry) => `${entry.method} ${entry.path} ${entry.body}`.replaceAll(investigationId, ':investigation'))
    .sort();
}

/** How many times each source read was asked, by method and route. */
export const sourceReadCounts = (recorded: readonly Recorded[]): Readonly<Record<string, number>> =>
  recorded.filter((entry) => entry.kind === 'source read').reduce<Record<string, number>>((counts, entry) => ({ ...counts, [`${entry.method} ${entry.route}`]: (counts[`${entry.method} ${entry.route}`] ?? 0) + 1 }), {});
