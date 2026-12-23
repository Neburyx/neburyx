import { isPlainRelationship } from './normalize/edge.js';
import type { NormalizeModel } from './normalize/model.js';
import { isPlainNode } from './normalize/node.js';
import type { Row } from './types.js';

function holdsIn(value: unknown, hidden: NonNullable<NormalizeModel['hidden']>): boolean {
  if (isPlainNode(value)) return value.labels.some((label) => hidden.labels.has(label));
  if (isPlainRelationship(value)) return hidden.relationshipTypes.has(value.type);
  return typeof value === 'object' && value !== null && Object.values(value).some((part) => holdsIn(part, hidden));
}

/** Statements refuse what is hidden, so a row that holds it means a statement lost its condition: the whole read is refused before anything is made from its rows. */
export const holdsHidden = (rows: readonly Row[], hidden: NormalizeModel['hidden']): boolean => hidden !== undefined && rows.some((row) => holdsIn(row, hidden));
