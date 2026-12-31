import { z } from 'zod';
import { threadRetentionValueSchema } from './thread-retention.js';

export const AI_DATA_STATES = ['configured', 'not-configured', 'no-provider', 'deployment'] as const;

export const aiTracingSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('off') }),
  z.strictObject({ state: z.literal('incomplete') }),
  /** `host` is the host and custom port of the address traces go to, or null when the address cannot be read as a web address. */
  z.strictObject({ state: z.literal('on'), host: z.string().max(300).nullable() }),
]);
export type AiTracing = z.infer<typeof aiTracingSchema>;

const assistantContextSchema = z.strictObject({ text: z.boolean(), turns: z.int().min(1).max(100) });

const providerSchema = z.strictObject({ name: z.literal('anthropic'), host: z.string().min(1).max(300) });

export const aiDataFeatureSchema = z.strictObject({
  feature: z.enum(['ask', 'summary', 'assistant']),
  state: z.enum(AI_DATA_STATES),
  /** Null when the settings of the feature are not read. */
  model: z.string().nullable(),
});
export type AiDataFeature = z.infer<typeof aiDataFeatureSchema>;

const aiDataExampleSchema = z.strictObject({
  feature: aiDataFeatureSchema.shape.feature,
  title: z.string().min(1).max(100),
  sections: z.array(z.strictObject({ title: z.string().min(1).max(100), text: z.string().max(100_000) })).max(50),
  /** Set where the request can be made only while that feature is on. */
  needs: z.literal('summary').optional(),
});
export type AiDataExample = z.infer<typeof aiDataExampleSchema>;

export const adminAiDataResponseSchema = z.strictObject({
  /** Null when no AI feature is part of this deployment. */
  policy: z
    .strictObject({
      /** Null when no model provider is configured. */
      provider: providerSchema.nullable(),
      features: z.array(aiDataFeatureSchema).max(3),
      /** Null while the assistant is turned off by the deployment, when the tracing setting is not read. */
      tracing: aiTracingSchema.nullable(),
      /** How much of a thread the assistant is given; null while its settings are not read. */
      assistantContext: assistantContextSchema.nullable(),
      /** For how many days the application database keeps the calls of a feature; null while its settings are not read. */
      keptDays: z.strictObject({ summary: z.number().int().positive().nullable(), assistant: z.number().int().positive().nullable() }),
      /** What a close does with the assistant's chats; left out while that cannot be read. */
      threadRetention: threadRetentionValueSchema.optional(),
      /** Made-up examples of the requests of the configured features; no text of a file of the operator's and nothing of any source. */
      examples: z.array(aiDataExampleSchema).max(10),
    })
    .nullable(),
});
export type AdminAiDataResponse = z.infer<typeof adminAiDataResponseSchema>;

/** What the running AI features say about themselves. It holds no key and no text of the operator's. */
export interface AiDataFacts {
  readonly provider: z.infer<typeof providerSchema>;
  /** The model of each feature whose settings were read. */
  readonly models: Readonly<Partial<Record<AiDataFeature['feature'], string>>>;
  /** Absent while the assistant is turned off, when the tracing setting is not read. */
  readonly tracing?: AiTracing | undefined;
  /** Absent while the settings of the assistant are not read. */
  readonly assistantContext?: z.infer<typeof assistantContextSchema> | undefined;
  /** The days calls are kept, of each feature that keeps them and whose settings were read. */
  readonly keptDays?: Readonly<Partial<Record<'summary' | 'assistant', number>>> | undefined;
  /** One made-up request per feature whose settings were read. */
  readonly examples: readonly AiDataExample[];
}

/** How the test of one model ended. */
export const AI_CONNECTION_OUTCOMES = ['ok', 'timed-out', 'unreachable', 'rejected', 'model-not-found', 'rate-limited', 'provider-error', 'unusable-reply', 'refused', 'cancelled', 'name-not-recordable'] as const;
export type AiConnectionOutcome = (typeof AI_CONNECTION_OUTCOMES)[number];

export const adminAiConnectionTestResponseSchema = z.strictObject({
  /** When the answers were in; null where nothing was called. */
  testedAt: z.iso.datetime().nullable(),
  /** One for each distinct configured model, with the features that use it. */
  outcomes: z.array(z.strictObject({ model: z.string().min(1), features: z.array(aiDataFeatureSchema.shape.feature).min(1), outcome: z.enum(AI_CONNECTION_OUTCOMES) })).max(3),
});
export type AdminAiConnectionTestResponse = z.infer<typeof adminAiConnectionTestResponseSchema>;
