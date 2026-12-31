import { z } from 'zod';

/** The most changes one save takes: more sources than any mapping names. */
export const ADMIN_GRANTS_MAX_CHANGES = 200;

/** A configured source as the editor shows it: its id and alias and what the person holds on it, and nothing else about it. */
export const grantSourceSchema = z.strictObject({ sourceId: z.string(), name: z.string(), held: z.boolean(), sensitive: z.boolean() });
export type GrantSource = z.infer<typeof grantSourceSchema>;

export const adminUserGrantsResponseSchema = z.strictObject({
  userId: z.uuid(),
  role: z.enum(['administrator', 'investigator', 'viewer']).nullable(),
  disabled: z.boolean(),
  /** What a save names as `expectedVersion`. */
  version: z.number().int().nonnegative(),
  sources: z.array(grantSourceSchema),
  /** The person also holds grants on sources that are not configured any more: they are kept and cannot be edited. */
  keptElsewhere: z.boolean(),
  /** For a Viewer, two made-up values as a masked answer shows them. */
  preview: z.strictObject({ email: z.string(), phone: z.string() }).optional(),
});
export type AdminUserGrantsResponse = z.infer<typeof adminUserGrantsResponseSchema>;

/** One source the administrator changed. A grant a save does not name is left exactly as stored. */
export const grantChangeSchema = z
  .strictObject({ sourceId: z.string().min(1).max(200), held: z.boolean(), sensitive: z.boolean() })
  .refine((change) => change.held || !change.sensitive, 'a source that is not held has no sensitive grant');
export type GrantChange = z.infer<typeof grantChangeSchema>;

export const adminUserGrantsRequestSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative(),
  changes: z
    .array(grantChangeSchema)
    .min(1)
    .max(ADMIN_GRANTS_MAX_CHANGES)
    .refine((changes) => new Set(changes.map((change) => change.sourceId)).size === changes.length, 'a source is named once'),
});
export type AdminUserGrantsRequest = z.infer<typeof adminUserGrantsRequestSchema>;

/** The version of the person's grants after the save; nothing about any source. */
export const adminUserGrantsSavedSchema = z.strictObject({ version: z.number().int().nonnegative() });
export type AdminUserGrantsSaved = z.infer<typeof adminUserGrantsSavedSchema>;
