import { createHash } from 'node:crypto';
import { AppError } from '../errors.js';
import { canonicalText } from '../mapping/hash.js';
import type { SourceModel } from '../mapping/model.js';

export const SOURCE_CONNECTOR = 'neo4j';

export function identityHashOf(source: Pick<SourceModel, 'uri' | 'database'>): string {
  return createHash('sha256')
    .update(canonicalText({ connector: SOURCE_CONNECTOR, uri: source.uri, database: source.database }))
    .digest('hex');
}

/** The identity of a configured source by its id, as the application holds it now; a source that is not configured is `NOT_FOUND`. */
export const sourceIdentityOf = (sources: readonly SourceModel[]) => (sourceId: string): string => {
  const found = sources.find((source) => source.id === sourceId);
  if (found === undefined) throw new AppError('NOT_FOUND');
  return identityHashOf(found);
};
