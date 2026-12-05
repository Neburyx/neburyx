import './tracing-guard-load.js';
import type { ToolImplementation } from '@neburyx-kit/agent-kit';
import { z } from 'zod';

const end = z.strictObject({ entityType: z.string().min(1), stableId: z.string().min(1) });

/** The arguments with the turn's source in each named end: what the tool inside and every host record of the read see. */
export function withSourceInEnds(args: Readonly<Record<string, unknown>>, sourceId: string, fields: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).map(([name, value]) => [name, fields.includes(name) && typeof value === 'object' && value !== null ? { ...value, sourceId } : value]));
}

/**
 * The ends a model names are an entity type and a stable ID, as the text it reads shows them; the source is the turn's, filled in here, so the model never chooses one and an argument that names one is refused as an
 * unknown field. The tool inside still sees whole references and keeps its own checks.
 */
export function withScopedEnds(inner: ToolImplementation, sourceId: string, fields: readonly string[]): ToolImplementation {
  return {
    ...inner,
    schema: inner.schema.safeExtend(Object.fromEntries(fields.map((field) => [field, end]))),
    run: (args, ...rest) => inner.run(withSourceInEnds(args, sourceId, fields), ...rest),
  };
}
