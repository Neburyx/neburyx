import { restrictionKeyOf } from '../mapping/narrow.js';
import type { PlannedFrom } from './types.js';

/** Whether the person's access is no longer what a caller planned from: another restriction, or, for a plan that holds one, another masking or another version. */
export function viewChanged(from: PlannedFrom, now: PlannedFrom): boolean {
  return (
    (from.mask !== undefined && from.mask !== now.mask) ||
    (from.policyVersion !== undefined && from.policyVersion !== now.policyVersion) ||
    restrictionKeyOf(from.restriction) !== restrictionKeyOf(now.restriction)
  );
}
