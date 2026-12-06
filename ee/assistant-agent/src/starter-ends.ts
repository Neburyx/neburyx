import './tracing-guard-load.js';
import type { ToolImplementation } from '@neburyx-kit/agent-kit';
import { z } from 'zod';

const end = z.strictObject({ entityType: z.string().min(1), stableId: z.string().min(1) });
const TOKEN_MAX = 64;

/** An element the model was given a key for in the text it read, as the turn's one token table holds it. */
export interface TurnElement {
  readonly kind: string;
  readonly ref: { readonly entityType: string; readonly stableId: string };
}

/** The turn's one token table, read each time a call is made: the keys of the result the model last saw, fixed per model request by the turn (a tool builds none of its own). */
export type TurnTokens = () => ReadonlyMap<string, TurnElement>;

/** The type an unresolved token stands for: no mapped entity type is named so, so the read refuses it in the words of a wrong type. */
const UNKNOWN_TOKEN_TYPE = 'unknown-token';

/** An end as the model named it, made whole: an object gets the turn's source; a token the turn's table holds for an entity is that entity; any other string is a token the turn did not give and stands for nothing. */
function wholeEnd(value: unknown, sourceId: string, tokens: TurnTokens | undefined): unknown {
  if (typeof value === 'object' && value !== null) return { ...value, sourceId };
  if (typeof value !== 'string' || tokens === undefined) return value;
  const held = tokens().get(value);
  return held?.kind === 'entity' ? { entityType: held.ref.entityType, stableId: held.ref.stableId, sourceId } : { entityType: UNKNOWN_TOKEN_TYPE, stableId: value, sourceId };
}

/** The arguments with the turn's source in each named end: what the tool inside and every host record of the read see. A token the turn gave is replaced by the element it named. */
export function withSourceInEnds(args: Readonly<Record<string, unknown>>, sourceId: string, fields: readonly string[], tokens?: TurnTokens): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).map(([name, value]) => [name, fields.includes(name) ? wholeEnd(value, sourceId, tokens) : value]));
}

/**
 * The ends a model names are an entity type and a stable ID, as the text it reads shows them; the source is the turn's, filled in here, so the model never chooses one and an argument that names one is refused as an
 * unknown field. The tool inside still sees whole references and keeps its own checks.
 */
export function withScopedEnds(inner: ToolImplementation, sourceId: string, fields: readonly string[], tokens?: TurnTokens): ToolImplementation {
  const named = tokens === undefined ? end : z.union([end, z.string().min(1).max(TOKEN_MAX)]);
  return {
    ...inner,
    ...(tokens === undefined ? {} : { description: `${inner.description} An end may also be the key the text gave an element of this turn (for example n3).` }),
    schema: inner.schema.safeExtend(Object.fromEntries(fields.map((field) => [field, named]))),
    run: (args, ...rest) => inner.run(withSourceInEnds(args, sourceId, fields, tokens), ...rest),
  };
}
