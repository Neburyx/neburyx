import { z } from 'zod';
import { accessTagSchema } from './graph.js';

/**
 * What something the page keeps says of one source it came from, for a signed-in person: a text of what that source allowed them, which a change of their grants on other sources leaves as it is; a text of which source it was; and whether what was
 * answered may be kept. No text where no decision was made, and none of the three with no sign-in.
 */
export const answerTagFields = {
  allowanceTag: accessTagSchema.optional(),
  sourceTag: accessTagSchema.optional(),
  reusable: z.boolean().optional(),
} as const;

export type AnswerTags = z.infer<z.ZodObject<typeof answerTagFields>>;
