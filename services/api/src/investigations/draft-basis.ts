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
