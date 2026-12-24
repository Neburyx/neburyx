import type { PolicyDecision } from '@neburyx/contracts';
import { z } from 'zod';

const savedAccessSchema = z.strictObject({
  masked: z.boolean(),
  sensitive: z.boolean(),
  reveal: z.boolean(),
  hiddenEntityTypes: z.array(z.string()),
  hiddenRelationshipTypes: z.array(z.string()),
});

/** What of a signed-in person's access to a source bears on what a view of it shows them. A draft and a named view keep the one they were saved under. */
export type SavedAccess = z.infer<typeof savedAccessSchema>;

export const savedAccessOf = (decision: Extract<PolicyDecision, { allowed: true }>): SavedAccess => ({
  masked: decision.maskSensitive,
  sensitive: decision.sensitiveGrant,
  reveal: decision.mayReveal === true,
  hiddenEntityTypes: [...decision.restrictedEntityTypes],
  hiddenRelationshipTypes: [...decision.restrictedRelationshipTypes],
});

/** Whether less of the source is shown `now` than under what was recorded. A view with nothing recorded, and a person no sign-in resolved, are told nothing. */
export function narrowedSince(recorded: unknown, now: SavedAccess | undefined): boolean {
  const before = savedAccessSchema.safeParse(recorded);
  if (!before.success || now === undefined) return false;
  const { masked, sensitive, reveal, hiddenEntityTypes, hiddenRelationshipTypes } = before.data;
  return (
    (!masked && now.masked) ||
    (sensitive && !now.sensitive) ||
    (reveal && !now.reveal) ||
    now.hiddenEntityTypes.some((type) => !hiddenEntityTypes.includes(type)) ||
    now.hiddenRelationshipTypes.some((type) => !hiddenRelationshipTypes.includes(type))
  );
}
