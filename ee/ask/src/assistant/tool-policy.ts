import { z, type ZodObject, type ZodRawShape } from 'zod';
import type { Tool } from './tool-registry.js';
import type { HostCeilings, HostTool, RunCeilings } from '@neburyx/ee-assistant-agent';

/** The three kinds a tool may be: a registered gate operation, an in-memory analysis over authorized input, or local screening. */
const POLICY_KINDS = ['read', 'analysis', 'screening'] as const;
type PolicyKind = (typeof POLICY_KINDS)[number];

/** A field that would let a model choose the scope the host binds. */
const SCOPE_FIELDS = ['actor', 'actorid', 'principal', 'principalid', 'investigation', 'investigationid', 'source', 'sourceid', 'mask', 'masked', 'maskmode'];
/** A field that would let a model send query text. */
const QUERY_FIELDS = ['query', 'querytext', 'cypher', 'gql', 'sql', 'statement', 'where'];

/** What the check reads of one tool: no dependence on how the tool is built. */
export interface PolicyTool {
  readonly name: string;
  /** The kinds the tool declares; exactly one of the three is required. */
  readonly kinds: readonly string[];
  readonly schema: ZodObject<ZodRawShape>;
  /** The JSON Schema of the arguments, where the tool has a descriptor. */
  readonly inputSchema?: { readonly additionalProperties?: unknown; readonly properties?: Readonly<Record<string, unknown>> };
  readonly operation?: string;
}

export interface PolicyContext {
  readonly operations: readonly string[];
  readonly ceilings: Partial<HostCeilings>;
  readonly runCeilings?: RunCeilings;
}

export interface PolicyResult {
  readonly name: string;
  readonly kind: PolicyKind | undefined;
  readonly ok: boolean;
  /** The per-turn and per-run ceilings that apply to the tool and are configured. */
  readonly ceilings: { readonly turn: readonly string[]; readonly run: readonly string[] };
  readonly failures: readonly string[];
}

/** The per-turn ceilings each kind needs; a read also follows pages and counts reads. */
const REQUIRED: Readonly<Record<PolicyKind, readonly (keyof HostCeilings)[]>> = {
  read: ['steps', 'reads', 'pages', 'concurrentReads'],
  analysis: ['steps'],
  screening: ['steps'],
};
const RUN_NAMES: Readonly<Record<PolicyKind, readonly (keyof RunCeilings)[]>> = {
  read: ['steps', 'reads', 'rows'],
  analysis: ['steps', 'rows'],
  screening: ['steps', 'rows'],
};

const REFERENCE_FORMS: readonly unknown[] = ['stored', 'aggregate', 'derived', 'via'];

/** A `sourceId` is part of a reference, which the host checks against the source it bound: an element reference (`entityType` and `stableId`) or a relationship reference that names its form. Anywhere else it is a scope field. */
const isReferenceShape = (names: readonly string[], form: unknown): boolean => (names.includes('entityType') && names.includes('stableId')) || REFERENCE_FORMS.includes(form);

const zodLiteral = (schema: z.ZodType | undefined): unknown => (schema === undefined ? undefined : (schema as unknown as { readonly def: { readonly values?: readonly unknown[] } }).def.values?.[0]);

/** Every field name of a schema, nested objects, lists and optional values included. */
function zodFieldNames(schema: z.ZodType, depth = 0): string[] {
  if (depth > 8) return [];
  const { def } = schema as unknown as { readonly def: { readonly type: string; readonly shape?: Record<string, z.ZodType>; readonly element?: z.ZodType; readonly innerType?: z.ZodType; readonly options?: readonly z.ZodType[] } };
  if (def.type === 'object' && def.shape !== undefined) {
    const reference = isReferenceShape(Object.keys(def.shape), zodLiteral(def.shape.form));
    return Object.entries(def.shape).flatMap(([name, inner]) => [...(reference && name === 'sourceId' ? [] : [name]), ...zodFieldNames(inner, depth + 1)]);
  }
  if (def.type === 'array' && def.element !== undefined) return zodFieldNames(def.element, depth + 1);
  if (def.innerType !== undefined) return zodFieldNames(def.innerType, depth + 1);
  if (def.type === 'union' && def.options !== undefined) return def.options.flatMap((option) => zodFieldNames(option, depth + 1));
  return [];
}

function jsonFieldNames(schema: unknown, depth = 0): string[] {
  if (depth > 8 || typeof schema !== 'object' || schema === null) return [];
  return Object.entries(schema).flatMap(([name, value]) => {
    if (name === 'properties' && typeof value === 'object' && value !== null) {
      const reference = isReferenceShape(Object.keys(value), (value as { readonly form?: { readonly const?: unknown } }).form?.const);
      return Object.entries(value).flatMap(([field, inner]) => [...(reference && field === 'sourceId' ? [] : [field]), ...jsonFieldNames(inner, depth + 1)]);
    }
    return jsonFieldNames(value, depth + 1);
  });
}

const isKind = (value: string): value is PolicyKind => (POLICY_KINDS as readonly string[]).includes(value);
const positive = (value: number | undefined): boolean => value !== undefined && Number.isFinite(value) && value > 0;

/** Checks one tool: one known kind, a strict schema with no scope or query field, a read bound to a registered operation, and the ceilings that apply to it. */
export function checkToolPolicy(tool: PolicyTool, context: PolicyContext): PolicyResult {
  const failures: string[] = [];
  const known = tool.kinds.filter(isKind);
  const kind = tool.kinds.length === 1 ? known[0] : undefined;
  if (tool.kinds.length === 0 || known.length === 0) failures.push('the tool is of none of the three kinds');
  else if (tool.kinds.length > 1) failures.push('the tool is of more than one kind');

  const probe = tool.schema.safeParse({ __policy_probe__: 1 });
  const strict = !probe.success && probe.error.issues.some((issue) => issue.code === 'unrecognized_keys');
  if (!strict) failures.push('the schema of the arguments is not strict');
  if (tool.inputSchema !== undefined && tool.inputSchema.additionalProperties !== false) failures.push('the descriptor of the arguments is open');
  const fields = new Set([...zodFieldNames(tool.schema), ...jsonFieldNames(tool.inputSchema)]);
  for (const field of fields) {
    const plain = field.toLowerCase().replace(/[_-]/g, '');
    if (SCOPE_FIELDS.includes(plain)) failures.push(`the arguments hold a scope field: ${field}`);
    if (QUERY_FIELDS.includes(plain)) failures.push(`the arguments hold a query field: ${field}`);
  }

  if (kind === 'read') {
    if (tool.operation === undefined) failures.push('a read tool is bound to no operation');
    else if (!context.operations.includes(tool.operation)) failures.push('a read tool is bound to an operation the gate has not registered');
  } else if (tool.operation !== undefined) failures.push('only a read tool is bound to an operation');

  const turn: string[] = [];
  const run: string[] = [];
  if (kind !== undefined) {
    for (const name of REQUIRED[kind]) {
      if (positive(context.ceilings[name])) turn.push(name);
      else failures.push(`the per-turn ceiling ${name} is not configured`);
    }
    for (const name of RUN_NAMES[kind]) if (positive(context.runCeilings?.[name])) run.push(name);
  }
  return { name: tool.name, kind, ok: failures.length === 0, ceilings: { turn, run }, failures };
}

/** Checks a registry: one result per tool, in order, with a name offered twice failing both. */
export function checkToolRegistry(tools: readonly PolicyTool[], context: PolicyContext): PolicyResult[] {
  const seen = new Map<string, number>();
  for (const tool of tools) seen.set(tool.name, (seen.get(tool.name) ?? 0) + 1);
  return tools.map((tool) => {
    const result = checkToolPolicy(tool, context);
    return (seen.get(tool.name) ?? 0) > 1 ? { ...result, ok: false, failures: [...result.failures, 'the name is offered more than once'] } : result;
  });
}

/** The policy view of a tool of the host dispatch: a pattern tool runs through its registered pattern operation, so it is held to the rules of a read. */
export function policyToolOf(name: string, tool: HostTool): PolicyTool {
  const descriptor = tool.implementation.descriptor as { readonly inputSchema?: PolicyTool['inputSchema'] };
  return {
    name,
    kinds: [tool.kind === 'pattern' ? 'read' : tool.kind],
    schema: tool.implementation.schema,
    ...(descriptor.inputSchema === undefined ? {} : { inputSchema: descriptor.inputSchema }),
    ...(tool.operation === undefined ? {} : { operation: tool.operation }),
  };
}

/** The policy view of a tool of the product's own registry: its parameters are the strict arguments, a view or notes tool is an analysis over what the person may read, and an intent, template or pattern is a read through the gate under the name it is registered with. */
export function policyToolOfProduct(tool: Tool): PolicyTool {
  const read = tool.kind === 'intent' || tool.kind === 'template' || tool.kind === 'pattern';
  const shape: ZodRawShape = Object.fromEntries(tool.parameters.map((parameter) => [parameter, z.string().max(200).optional()]));
  return { name: tool.name, kinds: [read ? 'read' : 'analysis'], schema: z.strictObject(shape), ...(read ? { operation: tool.name } : {}) };
}
