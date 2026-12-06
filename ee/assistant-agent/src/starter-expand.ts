import './tracing-guard-load.js';
import { EXPAND_OPERATION, type ToolImplementation } from '@neburyx-kit/agent-kit';
import { z } from 'zod';
import type { Coverage, OperationDescriptor, ReadResult } from '@neburyx-kit/contracts';
import { type ExpandResponse, type GraphEdge, type TypeDescriptions } from '@neburyx/contracts';
import type { GateAnswer, GateOperation, GatePage, Projected } from '@neburyx/ee-ai-runtime';
import type { HostTool } from './host-dispatch.js';
import { edgeElement, nodeElement } from './starter-get-elements.js';
import { resolveEnds, withScopedEnds, type TurnTokens } from './starter-ends.js';
import { expandToolSpec } from './starter-specs.js';

type Element = Extract<ReadResult, { status: 'ok' }>['elements'][number];
type CountLabel = NonNullable<Projected['retrieved']>;

/** The most gate reads one call of the expansion makes, an upper bound the host declares, counted from the paths of the core's expansion: up to three gate runs (the page, the anchor fallback and the count), each of at most two source calls. */
export const EXPAND_GATE_READS = 6;

/** The longest window the gate reads, in days: a span of this many days or more is refused. */
export const EXPAND_WINDOW_MAX_DAYS = 3650;
const DAY_MS = 86_400_000;

export const EXPAND_NOT_FOUND_CODE = 'not-found';
export const EXPAND_NEIGHBOUR_TYPE_REQUIRED_CODE = 'neighbour-type-required';
export const EXPAND_ONE_NEIGHBOUR_TYPE_CODE = 'one-neighbour-type';
export const EXPAND_WINDOW_BOTH_ENDS_CODE = 'window-needs-both-ends';
export const EXPAND_WINDOW_SPAN_CODE = `window-span-under-${EXPAND_WINDOW_MAX_DAYS}-days`;
const NOT_AN_EXPAND_PAGE_CODE = 'not-an-expand-page';

/** The names of the mapping an expansion may use, as the gate's capability gives them for the source: entity types as neighbours, relationship types as the subset. Absent, none, and a tool built from none is not offered. */
export function expandNamesOf(descriptions: TypeDescriptions | undefined): { readonly neighbourTypes: readonly string[]; readonly relationshipTypes: readonly string[] } {
  return { neighbourTypes: descriptions?.entityTypes.map((type) => type.type) ?? [], relationshipTypes: descriptions?.relationshipTypes.map((type) => type.type) ?? [] };
}

const dateOf = (instant: string): string => instant.slice(0, 10);
const dayNumber = (instant: string): number => Math.floor(Date.parse(`${dateOf(instant)}T00:00:00Z`) / DAY_MS);

/** The label of a count of the gate as the library states it: its quality and value kept, never invented. */
function labelOf(count: ExpandResponse['pages'][number]['matchingTotal'], scope: string): CountLabel {
  if (count.quality === 'unknown' || count.value === undefined) return { quality: 'unknown', scope };
  if (count.quality === 'estimated') return { quality: 'estimated', value: count.value, scope, ...(count.observedAt === undefined ? {} : { observedAt: count.observedAt }) };
  return { quality: count.quality, value: count.value, scope };
}

const exact = (value: number, scope: string): CountLabel => ({ quality: 'exact', value, scope });

/**
 * One page of the one neighbour type as the library states it. Visibility is applied before anything is derived: a neighbour the caller may not inspect is left out with every relationship that reaches a node not shown, as if the
 * source had not given them, and nothing is counted about what is not shown. A neighbour total is stated only when it is the number of distinct neighbours shown, on a complete page whose window (if any) applied to every
 * relationship type, and nothing was left out: the gate's total may count relationships, and a relabelled figure would overcount.
 */
function projectExpand(response: ExpandResponse): Projected {
  if (response.pages.length !== 1) throw new Error(NOT_AN_EXPAND_PAGE_CODE);
  const [page] = response.pages;
  if (page === undefined) throw new Error(NOT_AN_EXPAND_PAGE_CODE);
  const keyOf = (ref: { readonly sourceId: string; readonly entityType: string; readonly stableId: string }): string => JSON.stringify([ref.sourceId, ref.entityType, ref.stableId]);
  const anchor = keyOf(response.ref);
  const shown = response.nodes.filter((node) => node.authorization.canInspect && keyOf(node.ref) !== anchor);
  const shownKeys = new Set([anchor, ...shown.map((node) => keyOf(node.ref))]);
  const edges: GraphEdge[] = response.edges.filter((edge) => shownKeys.has(keyOf(edge.from)) && shownKeys.has(keyOf(edge.to)));
  const leftOut = response.nodes.filter((node) => !node.authorization.canInspect).length + (response.edges.length - edges.length) > 0;
  const elements: Element[] = [...shown.map(nodeElement), ...edges.map(edgeElement)];
  const notRead: { code: string; count?: CountLabel }[] = [];
  if (response.window !== undefined) notRead.push({ code: 'window-whole-utc-days' });
  if (page.window !== undefined && page.window.applied !== 'full') notRead.push({ code: page.window.applied === 'none' ? 'window-not-applied' : 'window-partly-applied', ...(page.window.notAppliedTo.length === 0 ? {} : { count: exact(page.window.notAppliedTo.length, 'relationship-types') }) });
  if (!leftOut && page.window?.undatedLeftOut !== undefined && page.window.undatedLeftOut > 0) notRead.push({ code: 'undated-left-out', count: exact(page.window.undatedLeftOut, 'relationships') });
  const complete = !page.hasMore && (page.window === undefined || page.window.applied === 'full');
  const supported = complete && !leftOut && shown.length > 0 && page.matchingTotal.quality === 'exact' && page.matchingTotal.value === shown.length;
  const facets = supported ? [{ by: 'entityType', value: page.neighborType, count: labelOf(page.matchingTotal, 'neighbours') }] : [];
  const left = page.hasMore ? { quality: 'unknown' as const, scope: 'not-retrieved' } : exact(0, 'not-retrieved');
  return {
    elements,
    retrieved: exact(shown.length, 'page'),
    scope: 'page',
    notRetrieved: left,
    notRead,
    ...(facets.length === 0 ? {} : { data: { facets } }),
    ...(page.hasMore ? { stop: 'page' as const } : {}),
    ...(page.nextCursor === undefined ? {} : { continuation: page.nextCursor }),
  };
}

function projectRun(answer: GateAnswer): Projected {
  if (answer.kind !== 'run' || answer.result.templateId !== 'expand') return { elements: [] };
  return projectExpand(answer.result.result);
}

function projectPage(page: GatePage): Projected {
  if (page.kind !== 'resume' || page.result.templateId !== 'expand') throw new Error(NOT_AN_EXPAND_PAGE_CODE);
  return projectExpand(page.result.result);
}

/** The operation's parameters for this request: the neighbour type is exactly one name of the mapping, the relationship types a subset of its names, and nothing else is open. */
function descriptorOf(names: ReturnType<typeof expandNamesOf>): OperationDescriptor {
  const base = EXPAND_OPERATION.parameters as { properties: Record<string, unknown> };
  return {
    ...EXPAND_OPERATION,
    parameters: {
      ...base,
      properties: {
        ...base.properties,
        neighbourTypes: { type: 'array', items: { type: 'string', enum: [...names.neighbourTypes] }, minItems: 1, maxItems: 1 },
        relationshipTypes: { type: 'array', items: { type: 'string', enum: [...names.relationshipTypes] } },
      },
      required: ['entity', 'neighbourTypes'],
    },
  };
}

const DIRECTIONS = { out: 'out', in: 'in', any: 'both' } as const;

/**
 * The `expand` operation: one hop from one entity through the one neighbour type the caller names, read through the runner's expansion at the host's page size, and the core's own cursor of that type to continue (verified by the core
 * on resume; this operation signs nothing). A window with both ends is read as whole UTC days.
 */
export function expandOperation(names: ReturnType<typeof expandNamesOf>, options: { readonly pageSize: number }): GateOperation {
  return {
    descriptor: descriptorOf(names),
    bound: { kind: 'page-limit', parameter: 'limit', max: options.pageSize, fallback: options.pageSize },
    maxGateReads: EXPAND_GATE_READS,
    resumesWithCursor: true,
    bind: (parameters, continuation) => {
      // the reader has checked the parameters against the operation's schema
      const given = parameters as { readonly entity: { readonly entityType: string; readonly stableId: string }; readonly neighbourTypes: readonly string[]; readonly relationshipTypes?: readonly string[]; readonly direction?: keyof typeof DIRECTIONS; readonly from?: string; readonly to?: string; readonly limit: number };
      const params = {
        ref: { entityType: given.entity.entityType, stableId: given.entity.stableId },
        neighborTypes: [...given.neighbourTypes],
        direction: DIRECTIONS[given.direction ?? 'any'],
        ...(given.relationshipTypes === undefined || given.relationshipTypes.length === 0 ? {} : { relTypes: [...given.relationshipTypes] }),
        ...(given.from === undefined || given.to === undefined ? {} : { window: { from: dateOf(given.from), to: dateOf(given.to) } }),
        limit: given.limit,
      };
      if (continuation === undefined) return { kind: 'run', input: { templateId: 'expand', params } };
      return { kind: 'resume', input: { templateId: 'expand', params, resume: { cursor: continuation } } };
    },
    project: projectRun,
    projectPage,
  };
}

/**
 * The checks the schema cannot state, before any read: an entity of another source is an unknown entity, exactly one neighbour type is named (never widened to every type), and a window has both ends and is under the
 * gate's span. Each refusal is a plain code that names what applied.
 */
function withExpandChecks(inner: ToolImplementation, sourceId: string): ToolImplementation {
  return {
    ...inner,
    run: async (args, ...rest) => {
      const entity = args.entity as { readonly sourceId?: unknown } | undefined;
      if (entity?.sourceId !== sourceId) return { status: 'refused', code: EXPAND_NOT_FOUND_CODE };
      const types = args.neighbourTypes;
      if (!Array.isArray(types) || types.length === 0) return { status: 'refused', code: EXPAND_NEIGHBOUR_TYPE_REQUIRED_CODE };
      if (types.length > 1) return { status: 'refused', code: EXPAND_ONE_NEIGHBOUR_TYPE_CODE };
      const { from, to } = args;
      if ((from === undefined) !== (to === undefined)) return { status: 'refused', code: EXPAND_WINDOW_BOTH_ENDS_CODE };
      if (typeof from === 'string' && typeof to === 'string' && dayNumber(to) - dayNumber(from) >= EXPAND_WINDOW_MAX_DAYS) return { status: 'refused', code: EXPAND_WINDOW_SPAN_CODE };
      return inner.run(args, ...rest);
    },
  };
}

/**
 * The tool: the kit's spec over the mapping's names, with its checks in front of the read. No tool is built when the mapping gives no neighbour type or no relationship type. The step's event holds the names of the mapping used
 * (the neighbour type, the relationship types named and the direction), the number of relationship types named (none named means every eligible one) and the days of the window, never a value.
 */
export function expandTool(options: { readonly sourceId: string; readonly names: ReturnType<typeof expandNamesOf>; readonly record: (coverage: Coverage) => string; readonly pageSize: number; readonly tokens?: TurnTokens }) {
  const { neighbourTypes, relationshipTypes } = options.names;
  const [firstNeighbour, ...otherNeighbours] = neighbourTypes;
  const [firstRelationship, ...otherRelationships] = relationshipTypes;
  if (firstNeighbour === undefined || firstRelationship === undefined) return undefined;
  const listed = (value: unknown, names: readonly string[]): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && names.includes(entry)) : []);
  const closed = (inner: ToolImplementation): ToolImplementation => ({
    ...inner,
    schema: inner.schema.safeExtend({
      neighbourTypes: z.array(z.enum([firstNeighbour, ...otherNeighbours])).min(1).max(1),
      relationshipTypes: z.array(z.enum([firstRelationship, ...otherRelationships])).optional(),
    }),
  });
  return {
    spec: expandToolSpec({ recordCoverage: options.record }),
    operation: expandOperation(options.names, { pageSize: options.pageSize }),
    wrap: (implementation: ToolImplementation): ToolImplementation => withScopedEnds(withExpandChecks(closed(implementation), options.sourceId), options.sourceId, ['entity'], options.tokens),
    reads: EXPAND_GATE_READS,
    /** One page at most: the host's page size; more left is a page stop, and the kit follows no further page. */
    rowsAtMost: (() => options.pageSize) satisfies NonNullable<HostTool['rowsAtMost']>,
    resolve: ((args) => resolveEnds(args, ['entity'], options.tokens)) satisfies NonNullable<HostTool['resolve']>,
    /** Names of the mapping only, and only those the mapping lists (a type the model made up is never recorded); an empty relationship subset is recorded as none named, never as the whole list. */
    names: ((args) => ({
      neighbourType: listed(args.neighbourTypes, neighbourTypes),
      relationshipTypes: listed(args.relationshipTypes, relationshipTypes),
      direction: [typeof args.direction === 'string' && ['out', 'in', 'any'].includes(args.direction) ? args.direction : 'any'],
      ...(typeof args.from === 'string' && typeof args.to === 'string' ? { windowFrom: [dateOf(args.from)], windowTo: [dateOf(args.to)] } : {}),
    })) satisfies NonNullable<HostTool['names']>,
    counts: ((args) => ({
      relationshipTypesNamed: listed(args.relationshipTypes, relationshipTypes).length,
      pageLimit: options.pageSize,
      ...(typeof args.from === 'string' && typeof args.to === 'string' ? { windowDays: Math.max(0, dayNumber(args.to) - dayNumber(args.from) + 1) } : {}),
    })) satisfies NonNullable<HostTool['counts']>,
  };
}
