import './tracing-guard-load.js';
import { SEARCH_ENTITIES_OPERATION, MAX_NODES, MAX_VALUE_LENGTH, type ToolImplementation } from '@neburyx-kit/agent-kit';
import { z } from 'zod';
import type { Coverage, OperationDescriptor, ReadResult } from '@neburyx-kit/contracts';
import { MAX_SEARCH_TEXT_LENGTH, SEARCH_GROUP_CAP, type AskSearchableType, type GraphNode } from '@neburyx/contracts';
import type { GateOperation, GatePage, Projected } from '@neburyx/ee-ai-runtime';
import type { HostTool } from './host-dispatch.js';
import { nodeElement } from './starter-get-elements.js';
import { searchEntitiesSpec } from './starter-specs.js';

type Element = Extract<ReadResult, { status: 'ok' }>['elements'][number];
type CountLabel = NonNullable<Projected['retrieved']>;

/**
 * The most source reads one call of the search operation makes, an upper bound the host declares, counted from the paths of the core's search service: the schema read, the page of the exact group and the facet read, each a gate
 * run of at most two source calls (an index check and the statement). The dispatch spends one `reads` unit for the call; the reader spends the rest before any gate call.
 */
export const SEARCH_GATE_READS = 5;

/** The refusal of a value the gate would not take: the gate's bound binds over the kit's longer one, and the code names it. */
export const SEARCH_VALUE_TOO_LONG_CODE = `value-over-${MAX_SEARCH_TEXT_LENGTH}`;
const NOT_SEARCHABLE_CODE = 'not-searchable';
const GROUP_FAILED_CODE = 'group-failed';
const NO_STABLE_ID_CODE = 'no-stable-id';
const NOT_AN_EXACT_PAGE_CODE = 'not-an-exact-page';
const INDEX_UNAVAILABLE_CODE = 'index-unavailable';
const MORE_AVAILABLE_CODE = 'more-available';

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
 * The page size and the page limit the tool is built with: the gate's search page is `min(25, the source's page)`, and the pages the kit allows are `floor(25 / pageSize)`, lowered by the pages ceiling of the turn. A call reads one page
 * whatever the limit (the host's charge is for one page and its continuation is the core's cursor); the kit refuses a limit that does not fit (`SearchConfigError`).
 */
export function searchPaging(sourcePage: number, pagesCeiling: number): { readonly pageSize: number; readonly maxPages: number } {
  const pageSize = Math.max(1, Math.min(SEARCH_GROUP_CAP, Math.floor(sourcePage)));
  return { pageSize, maxPages: Math.max(1, Math.min(Math.floor(MAX_NODES / pageSize), Math.floor(pagesCeiling))) };
}

const labelOf = (value: number, scope: string): CountLabel => ({ quality: 'exact', value, scope });

/**
 * The page of the exact group as the library states it. Visibility is applied before anything is derived from the page: a node the caller may not inspect, and a hit whose searched property is masked, are left out as if the source
 * had not matched them, so the nodes, the count of the page and what is said of the rest are those of what is shown. A page with a cursor is partial (`more-available`), so the dispatch never reads on past the one page the host sized.
 * The hits the page could not name are a note without a count: a figure would count what is not shown.
 */
function pageOf(nodes: readonly GraphNode[], cursor: string | undefined, extra: { readonly property: string | undefined; readonly unreferenced: number; readonly failed: boolean; readonly searchable: boolean; readonly disabled: number }): Projected {
  const shown = nodes.filter((node) => node.authorization.canInspect && !node.properties.some((property) => property.key === extra.property && property.masked));
  const elements: Element[] = shown.map(nodeElement);
  const notRead: { code: string; count?: CountLabel }[] = [];
  if (!extra.searchable) notRead.push({ code: NOT_SEARCHABLE_CODE });
  if (extra.failed) notRead.push({ code: GROUP_FAILED_CODE });
  if (extra.disabled > 0) notRead.push({ code: INDEX_UNAVAILABLE_CODE, count: labelOf(extra.disabled, 'entity-types') });
  if (extra.unreferenced > 0) notRead.push({ code: NO_STABLE_ID_CODE });
  if (cursor !== undefined) notRead.push({ code: MORE_AVAILABLE_CODE });
  return { elements, retrieved: labelOf(elements.length, 'page'), scope: 'page', notRead, ...(cursor === undefined ? {} : { continuation: cursor }) };
}

/** The projection of what the gate answered: a first page of the exact group, or the next page of it. A page of another kind is never produced by this operation and fails closed. */
function projectSearchPage(page: GatePage): Projected {
  if (page.kind === 'narrowed-search') {
    const { result, narrowed } = page.result;
    const disabled = result.disabledTypes.filter((entry) => entry.property === narrowed.property).length;
    return pageOf(result.exact, result.exactNextCursor, { property: narrowed.property, unreferenced: result.exactUnreferenced?.length ?? 0, failed: result.failures.some((failure) => failure.group === 'exact'), searchable: result.searchable, disabled });
  }
  if (page.result.templateId !== 'search-more' || page.result.result.group !== 'exact') throw new Error(NOT_AN_EXACT_PAGE_CODE);
  const { result, narrowed } = page.result;
  return pageOf(result.nodes, result.nextCursor, { property: narrowed?.property, unreferenced: result.unreferenced?.length ?? 0, failed: result.failure !== undefined, searchable: true, disabled: 0 });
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

/** What the model is offered: the property is one of the mapping's names, and the text says the gate's bound (the explicit refusal of a longer value stays, so the schema allows the kit's length). */
function closedSchema(inner: ToolImplementation, properties: readonly string[]): ToolImplementation {
  const [first, ...rest] = properties;
  if (first === undefined) return inner;
  return { ...inner, schema: inner.schema.safeExtend({ property: z.enum([first, ...rest]), value: z.string().min(1).max(MAX_VALUE_LENGTH).describe(`The value to match exactly; at most ${MAX_SEARCH_TEXT_LENGTH} characters.`) }) };
}

/** A value over the gate's bound is refused before any read, with a code that names the bound; the kit's schema, which allows more, has passed it. */
function withValueBound(inner: ToolImplementation): ToolImplementation {
  return { ...inner, run: async (args, ...rest) => (typeof args.value === 'string' && [...args.value].length > MAX_SEARCH_TEXT_LENGTH ? { status: 'refused', code: SEARCH_VALUE_TOO_LONG_CODE } : inner.run(args, ...rest)) };
}

/**
 * The tool: the kit's spec over the properties the mapping lists, and nothing without one (no tool is built for an empty list: the caller offers none). `pageSize` and `maxPages` come from `searchPaging`;
 * a pair the kit refuses throws `SearchConfigError`. The step's event holds the length of the value as a count and the searched property's name (a name of the mapping), never the value. The kit's schema allows a value longer than the gate's bound of 200 characters; that one is refused with a code.
 */
export function searchEntitiesTool(options: { readonly types: readonly AskSearchableType[]; readonly record: (coverage: Coverage) => string; readonly pageSize: number; readonly maxPages: number }) {
  const { properties } = searchableOf(options.types);
  if (properties.length === 0) return undefined;
  return {
    spec: searchEntitiesSpec({ searchable: properties, recordCoverage: options.record, pageSize: options.pageSize, maxPages: options.maxPages }),
    operation: searchEntitiesOperation(options.types),
    wrap: (inner: ToolImplementation): ToolImplementation => withValueBound(closedSchema(inner, properties)),
    reads: SEARCH_GATE_READS,
    /** One page at most: the operation's page cap; the dispatch never reads past the one page the host sized. */
    rowsAtMost: (() => SEARCH_GROUP_CAP) satisfies NonNullable<HostTool['rowsAtMost']>,
    names: ((args) => ({ searchProperty: typeof args.property === 'string' && properties.includes(args.property) ? [args.property] : [] })) satisfies NonNullable<HostTool['names']>,
    counts: ((args) => ({ valueLength: typeof args.value === 'string' ? [...args.value].length : 0 })) satisfies NonNullable<HostTool['counts']>,
  };
}
