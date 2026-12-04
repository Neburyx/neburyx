import './tracing-guard-load.js';
import { SEARCH_ENTITIES_OPERATION, MAX_NODES, type ToolImplementation } from '@neburyx-kit/agent-kit';
import type { Coverage, OperationDescriptor, ReadResult } from '@neburyx-kit/contracts';
import { ExtensionRefusal, MAX_SEARCH_TEXT_LENGTH, SEARCH_GROUP_CAP, type AskSearchableType, type AuditSink, type GraphNode } from '@neburyx/contracts';
import type { GateOperation, GatePage, Projected } from '@neburyx/ee-ai-runtime';
import type { HostTool } from './host-dispatch.js';
import { nodeElement } from './starter-get-elements.js';
import { searchEntitiesSpec } from './starter-specs.js';

type Element = Extract<ReadResult, { status: 'ok' }>['elements'][number];
type CountLabel = NonNullable<Projected['retrieved']>;

/**
 * The most gate reads one call of the search operation makes, an upper bound the host declares: the group page, the facet read, the schema read and one context read (the facets and the context are planned from
 * the plans the narrowing does not touch). The dispatch spends one `reads` unit for the call; the reader spends the rest before any gate call.
 */
export const SEARCH_GATE_READS = 4;

/** The refusal of a value the gate would not take: the gate's bound binds over the kit's longer one, and the code names it. */
export const SEARCH_VALUE_TOO_LONG_CODE = `value-over-${MAX_SEARCH_TEXT_LENGTH}`;
const NOT_SEARCHABLE_CODE = 'not-searchable';
const GROUP_FAILED_CODE = 'group-failed';
const NO_STABLE_ID_CODE = 'no-stable-id';
const NOT_AN_EXACT_PAGE_CODE = 'not-an-exact-page';

/** The properties the mapping marks searchable for the exact group, each with the entity types that hold it, in the mapping's order: names of the mapping only, never a value. The list the capability gave for this request is the only source (masked keys are already left out by the core). */
export function searchableOf(types: readonly AskSearchableType[]): { readonly properties: readonly string[]; readonly typesOf: ReadonlyMap<string, readonly string[]> } {
  const typesOf = new Map<string, string[]>();
  for (const type of types) {
    for (const property of type.exact) {
      const held = typesOf.get(property);
      if (held === undefined) typesOf.set(property, [type.entityType]);
      else if (!held.includes(type.entityType)) held.push(type.entityType);
    }
  }
  return { properties: [...typesOf.keys()], typesOf };
}

/**
 * The page size and the page limit the tool is built with: the gate's search page is `min(25, the source's page)`, and the pages one call may merge are `floor(25 / pageSize)`, lowered by the pages ceiling of the turn.
 * The kit refuses a limit that does not fit (`SearchConfigError`).
 */
export function searchPaging(sourcePage: number, pagesCeiling: number): { readonly pageSize: number; readonly maxPages: number } {
  const pageSize = Math.max(1, Math.min(SEARCH_GROUP_CAP, Math.floor(sourcePage)));
  return { pageSize, maxPages: Math.max(1, Math.min(Math.floor(MAX_NODES / pageSize), Math.floor(pagesCeiling))) };
}

const labelOf = (value: number, scope: string): CountLabel => ({ quality: 'exact', value, scope });

/** The page of the exact group as the library states it. A node the caller may not inspect is left out without a trace, as a match with masked values never reaches the answer: no figure of the gate is passed on, so no count of what is hidden exists. */
function pageOf(nodes: readonly GraphNode[], cursor: string | undefined, unreferenced: number, failed: boolean, searchable: boolean): Projected {
  const shown = nodes.filter((node) => node.authorization.canInspect);
  const elements: Element[] = shown.map(nodeElement);
  const notRead: { code: string; count?: CountLabel }[] = [];
  if (!searchable) notRead.push({ code: NOT_SEARCHABLE_CODE });
  if (failed) notRead.push({ code: GROUP_FAILED_CODE });
  if (unreferenced > 0) notRead.push({ code: NO_STABLE_ID_CODE, count: labelOf(unreferenced, 'page') });
  return { elements, retrieved: labelOf(elements.length, 'page'), scope: 'page', notRead, ...(cursor === undefined ? {} : { continuation: cursor }) };
}

/** The projection of what the gate answered: a first page of the exact group, or the next page of it. A page of another kind is never produced by this operation and fails closed. */
function projectSearchPage(page: GatePage): Projected {
  if (page.kind === 'narrowed-search') {
    const { result } = page.result;
    return pageOf(result.exact, result.exactNextCursor, result.exactUnreferenced?.length ?? 0, result.failures.some((failure) => failure.group === 'exact'), result.searchable);
  }
  if (page.result.templateId !== 'search-more' || page.result.result.group !== 'exact') throw new Error(NOT_AN_EXACT_PAGE_CODE);
  const { result } = page.result;
  return pageOf(result.nodes, result.nextCursor, result.unreferenced?.length ?? 0, result.failure !== undefined, true);
}

/** The parameters of the operation for this request: the property is one the mapping lists (so an unlisted one is refused by the schema, before any read) and the value is at most the gate's bound. */
function descriptorOf(properties: readonly string[]): OperationDescriptor {
  return {
    ...SEARCH_ENTITIES_OPERATION,
    parameters: {
      type: 'object',
      properties: { property: { type: 'string', enum: [...properties] }, value: { type: 'string', minLength: 1, maxLength: MAX_SEARCH_TEXT_LENGTH } },
      required: ['property', 'value'],
      additionalProperties: false,
    },
  };
}

/**
 * The `search_entities` operation: one value searched in one property the mapping lists, through the exact group of the gate's search narrowed to that property. The value is only a parameter, the page is read at the
 * gate's page, and the continuation is the core's own cursor of the group, verified by the core on resume. The operation signs and reads nothing of it.
 */
export function searchEntitiesOperation(types: readonly AskSearchableType[]): GateOperation {
  const { properties, typesOf } = searchableOf(types);
  return {
    descriptor: descriptorOf(properties),
    bound: { kind: 'page-limit', parameter: 'limit', max: SEARCH_GROUP_CAP, fallback: SEARCH_GROUP_CAP },
    maxGateReads: SEARCH_GATE_READS,
    resumesWithCursor: true,
    bind: (parameters, continuation) => {
      // the reader has checked the parameters against the operation's schema
      const { property, value } = parameters as { readonly property: string; readonly value: string };
      const params = { entityTypes: [...(typesOf.get(property) ?? [])], text: value };
      const narrow = { group: 'exact' as const, property };
      if (continuation === undefined) return { kind: 'narrowed-search', input: { params, narrow } };
      return { kind: 'resume', input: { templateId: 'search', params, resume: { group: 'exact', cursor: continuation }, narrow } };
    },
    project: () => ({ elements: [] }),
    projectPage: projectSearchPage,
  };
}

/** The coverage records of the turn's searches that found no node: one key (`c` and digits) for each, unique within the store. A turn with no durable audit writer stores nothing and gives no answer. */
export function createCoverageStore(durable: () => AuditSink | undefined) {
  const records: { readonly key: string; readonly coverage: Coverage }[] = [];
  const record = (coverage: Coverage): string => {
    if (durable() === undefined) throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
    const key = `c${records.length + 1}`;
    records.push({ key, coverage });
    return key;
  };
  return { record, records: (): readonly (typeof records)[number][] => [...records] };
}

/** A value over the gate's bound is refused before any read, with a code that names the bound; the kit's schema, which allows more, has passed it. */
function withValueBound(inner: ToolImplementation): ToolImplementation {
  return { ...inner, run: async (args, ...rest) => (typeof args.value === 'string' && [...args.value].length > MAX_SEARCH_TEXT_LENGTH ? { status: 'refused', code: SEARCH_VALUE_TOO_LONG_CODE } : inner.run(args, ...rest)) };
}

/**
 * The tool: the kit's spec over the properties the mapping lists, and nothing without one (no tool is built for an empty list: the caller offers none). `pageSize` and `maxPages` come from `searchPaging`;
 * a pair the kit refuses throws `SearchConfigError`. The step's event holds the length of the value as a count and the hashed arguments, never the value.
 */
export function searchEntitiesTool(options: { readonly types: readonly AskSearchableType[]; readonly record: (coverage: Coverage) => string; readonly pageSize: number; readonly maxPages: number }) {
  const { properties } = searchableOf(options.types);
  if (properties.length === 0) return undefined;
  return {
    spec: searchEntitiesSpec({ searchable: properties, recordCoverage: options.record, pageSize: options.pageSize, maxPages: options.maxPages }),
    operation: searchEntitiesOperation(options.types),
    wrap: withValueBound,
    reads: SEARCH_GATE_READS,
    counts: ((args) => ({ valueLength: typeof args.value === 'string' ? [...args.value].length : 0 })) satisfies NonNullable<HostTool['counts']>,
  };
}
