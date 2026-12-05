import { z } from 'zod';

/** What the operator's lookup file lets a user see of one destination: never its URL path, query, credential or the property names behind its fields. */
export const lookupDestinationSchema = z.strictObject({
  id: z.string().min(1),
  label: z.string().min(1),
  host: z.string().min(1),
  kind: z.string().min(1),
  /** True when the destination's own entry allows a private address; the screen shows an "Internal network" badge for it. */
  internalNetwork: z.boolean(),
  entityTypes: z.array(z.string().min(1)),
  parameterNames: z.array(z.string().min(1)),
});

export const lookupDestinationsResponseSchema = z.strictObject({
  configured: z.boolean(),
  destinations: z.array(lookupDestinationSchema),
});

export type LookupDestination = z.infer<typeof lookupDestinationSchema>;
export type LookupDestinationsResponse = z.infer<typeof lookupDestinationsResponseSchema>;
