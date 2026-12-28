import { createHmac } from 'node:crypto';
import type { AccessMark } from '../identity/access-tag.js';
import { canonicalText } from '../mapping/hash.js';
import type { Documents } from './visible-items.js';

interface BasisOf {
  readonly mark: AccessMark;
  readonly investigationId: string;
  /** The draft as it is stored. */
  readonly stored: Documents;
  /** The draft as it is answered: what was left out of it is the difference. */
  readonly answered: Documents;
}

export type DraftBasis = (of: BasisOf) => string;

type Filters = Documents['queryContext']['filters'];

/**
 * A stored draft as a write under the loaded mapping keeps it, without the property filters no document may hold. A save of exactly what is shown stores this form and the basis is made of it, so such a save
 * keeps the basis whether or not something the person does not see is held beside it.
 */
export const asKept = ({ layout, queryContext }: Documents, keep: (filters: Filters) => Filters): Documents => ({ layout, queryContext: { ...queryContext, filters: keep(queryContext.filters) } });

/**
 * The basis of a signed-in person's draft: the same text for the same person, access to the source, stored draft and answer, another for a change of any of them, and of a fixed length however much was
 * left out. It is made with a key, so it cannot be used to check a guess of what is hidden.
 */
export function createDraftBasis(key: Buffer): DraftBasis {
  return ({ mark, investigationId, stored, answered }) =>
    createHmac('sha256', key)
      .update(canonicalText([mark.onSource, investigationId, [stored.layout, stored.queryContext], [answered.layout, answered.queryContext]]))
      .digest('base64url');
}
