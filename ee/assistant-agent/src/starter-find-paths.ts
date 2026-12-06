import './tracing-guard-load.js';
import { PATHS_DEFAULT_MAX_HOPS, PATHS_DEFAULT_MAX_PATHS, pathsOperationFor, type ToolImplementation } from '@neburyx-kit/agent-kit';
import { type ElementRef, type ReadResult, type ToolResult } from '@neburyx-kit/contracts';
import { PATHS_HOPS_MAX, PATHS_RESULTS_MAX, type GraphEdge, type GraphNode, type PathsResponse } from '@neburyx/contracts';
import type { GateOperation } from '@neburyx/ee-ai-runtime';
import { isHostResume, type HostTool } from './host-dispatch.js';
import { edgeElement, edgeKeyOf, entityKey, nodeElement } from './starter-get-elements.js';
import { resolveEnds, withScopedEnds, withSourceInEnds, type TurnTokens } from './starter-ends.js';
import { pathToolSpec } from './starter-specs.js';

type Element = Extract<ReadResult, { status: 'ok' }>['elements'][number];
type EdgeRef = Extract<Element, { from: unknown }>['ref'];

/** The code of the omission for gate paths that cannot be made into references the library accepts; they are counted, never lost silently. */
export const PATHS_NOT_SHOWN_CODE = 'paths-not-shown';
const INVALID_ARGUMENTS: ToolResult = { status: 'failed', code: 'invalid-arguments' };
const DEFAULT_PATHS = 10;
/** The code of the omission when more shortest paths exist than the limit; its count is a lower bound the loop counted (the paths returned and one more). */
const MORE_PATHS_CODE = 'more-paths';
const DESCRIPTION = 'Finds the shortest paths between two entities of one source, over the relationship types of the source, within a hop limit and a path limit. Only paths of the shortest length are searched; longer paths are not, and a result with none says only that none were found within the hops searched. The result says what was clamped and what was not searched.';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isPathsOk = (value: unknown): value is Extract<PathsResponse, { status: 'ok' }> => isRecord(value) && value.status === 'ok' && Array.isArray(value.paths);

/** The edges that can be one step: the relationship type and the two ends, in either direction; the same order for the same answer. */
function edgesOfStep(edges: readonly GraphEdge[], step: { readonly from: ElementRef; readonly to: ElementRef; readonly relationshipType: string }): readonly GraphEdge[] {
  return edges
    .filter((edge) => edge.type === step.relationshipType && ((entityKey(edge.from) === entityKey(step.from) && entityKey(edge.to) === entityKey(step.to)) || (entityKey(edge.from) === entityKey(step.to) && entityKey(edge.to) === entityKey(step.from))))
    .sort((left, right) => (edgeKeyOf(left) < edgeKeyOf(right) ? -1 : edgeKeyOf(left) > edgeKeyOf(right) ? 1 : 0));
}

/**
 * The `find_paths` operation over the gate's `shortest-paths` template: the two ends, the relationship types (the model's subset, or all the source's mapped types, always sent), the hop bound and the path limit.
 * The registered operation is the kit's, with the types as an enum of the source's mapping; the host selects the template, no request names it. The gate answers the shortest paths with the nodes and relationships
 * they walk; each step is made into the stored, aggregate or derived reference of the relationship it walks, and a path that cannot be made is counted and reported.
 */
export function findPathsOperation(relationshipTypes: readonly string[]): GateOperation {
  return {
    descriptor: pathsOperationFor(relationshipTypes),
    bound: { kind: 'page-limit', parameter: 'maxPaths', max: PATHS_RESULTS_MAX, fallback: DEFAULT_PATHS },
    resumable: true,
    bind: (parameters) => {
      // the reader has checked the parameters against the operation's schema
      const named = parameters as { readonly from: ElementRef; readonly to: ElementRef; readonly relationshipTypes: readonly string[]; readonly maxHops: number; readonly maxPaths: number };
      const end = ({ entityType, stableId }: ElementRef) => ({ entityType, stableId });
      return { kind: 'run', input: { templateId: 'shortest-paths', params: { ends: [end(named.from), end(named.to)], relTypes: [...named.relationshipTypes], maxHops: named.maxHops, limit: named.maxPaths } } };
    },
    project: (answer) => {
      if (answer.kind !== 'run' || answer.result.templateId !== 'shortest-paths' || !isPathsOk(answer.result.result)) return { elements: [] };
      const found = answer.result.result;
      const nodes = new Map<string, GraphNode>(found.nodes.map((node) => [entityKey(node.ref), node]));
      const elements = new Map<string, Element>();
      const paths: { nodes: ElementRef[]; edges: EdgeRef[] }[] = [];
      let dropped = 0;
      for (const path of found.paths) {
        const chain: ElementRef[] = [];
        const links: GraphEdge[] = [];
        let sound = path.steps.length > 0;
        for (const [index, step] of path.steps.entries()) {
          const [edge] = edgesOfStep(found.edges, step);
          if (edge === undefined || !nodes.has(entityKey(step.from)) || !nodes.has(entityKey(step.to))) sound = false;
          else links.push(edge);
          if (index === 0) chain.push(step.from);
          chain.push(step.to);
        }
        if (!sound) {
          dropped += 1;
          continue;
        }
        for (const ref of chain) {
          const held = nodes.get(entityKey(ref));
          if (held !== undefined) elements.set(entityKey(ref), nodeElement(held));
        }
        for (const edge of links) elements.set(edgeKeyOf(edge), edgeElement(edge));
        paths.push({ nodes: chain, edges: links.map((edge) => edgeElement(edge).ref as EdgeRef) });
      }
      const notRead = [
        ...(dropped > 0 ? [{ code: PATHS_NOT_SHOWN_CODE, count: { quality: 'exact' as const, value: dropped, scope: 'page' } }] : []),
        ...(found.capReached ? [{ code: MORE_PATHS_CODE, count: { quality: 'lowerBound' as const, value: paths.length + 1, scope: 'page' } }] : []),
      ];
      return {
        elements: [...elements.values()],
        retrieved: { quality: 'exact', value: [...elements.values()].filter((element) => 'from' in element).length, scope: 'page' },
        scope: 'page',
        data: { paths },
        ...(notRead.length > 0 ? { notRead } : {}),
      };
    },
  };
}

const omittedOf = (result: ToolResult): readonly { readonly code: string; readonly count?: { readonly quality: string; readonly value?: number } }[] => (result.status === 'partial' ? result.omitted : []);

/** What a result says in words, from what the gate and the loop counted: the hops searched, the paths returned, a stop at the limit or the time, and never "no path": a bounded search that found none says none were found within the hops. */
function sentencesOf(result: ToolResult | undefined, hops: number, limit: number): readonly string[] {
  if (result === undefined || (result.status !== 'ok' && result.status !== 'partial')) return [];
  const omitted = omittedOf(result);
  if (omitted.some((entry) => entry.code === 'heavy')) return [];
  const listed = Array.isArray(result.output.paths) ? result.output.paths.length : 0;
  const timedOut = omitted.some((entry) => entry.code === 'timeout');
  const more = omitted.find((entry) => entry.code === MORE_PATHS_CODE);
  if (listed === 0) {
    return timedOut
      ? ['The search timed out before it finished; none were found so far, which does not say that none exist.']
      : [`None found within ${hops} hops. Only paths of the shortest length are searched, so a longer connection is not ruled out.`];
  }
  return [
    `${listed} path${listed === 1 ? '' : 's'} listed, searched up to ${hops} hops. Only paths of the shortest length were listed; longer paths were not searched (how many exist is unknown).`,
    ...(timedOut ? ['The search timed out: these are the paths found before it stopped.'] : []),
    ...(more === undefined ? [] : [`More shortest paths exist than the limit of ${limit}; at least ${more.count?.value ?? listed + 1} exist (a lower bound, never exact).`]),
  ];
}

/** The limits of one source, as the host holds them: `max_hops`, and the lower of `path_results_cap` and `max_page` (already taken by the caller). Whatever they are, the search never exceeds the gate's own ceilings. */
export interface PathLimits {
  readonly maxHops: number;
  readonly maxPaths: number;
}

const effective = (limits: PathLimits): PathLimits => ({ maxHops: Math.min(limits.maxHops, PATHS_HOPS_MAX), maxPaths: Math.min(limits.maxPaths, PATHS_RESULTS_MAX) });

/**
 * The `find_paths` tool of one turn for one source: the library's spec built with the source's relationship types, the clamps to the source's limits (a request above them runs at the limit and the result says so;
 * a request without bounds gets the library's defaults, clamped the same way), and a check that runs before any read. The two ends must be of the bound source, and a `continuation` is refused: the template is not paged.
 */
export function findPathsTool(options: { readonly sourceId: string; readonly relationshipTypes: readonly string[]; readonly limits: PathLimits; readonly tokens?: TurnTokens; readonly record: (coverage: Parameters<NonNullable<Parameters<typeof pathToolSpec>[0]>['recordCoverage']>[0]) => string }) {
  const { sourceId, relationshipTypes } = options;
  const limits = effective(options.limits);
  const used = (args: Readonly<Record<string, unknown>>): readonly string[] => (Array.isArray(args.relationshipTypes) && args.relationshipTypes.length > 0 ? (args.relationshipTypes as string[]) : relationshipTypes);
  const spec = pathToolSpec({ recordCoverage: options.record, relationshipTypes });
  const bounded = (args: Readonly<Record<string, unknown>>): Record<string, unknown> => ({ ...args, maxHops: args.maxHops ?? Math.min(PATHS_DEFAULT_MAX_HOPS, limits.maxHops), maxPaths: args.maxPaths ?? Math.min(PATHS_DEFAULT_MAX_PATHS, limits.maxPaths) });
  return {
    spec,
    operation: 'find_paths_between',
    countFields: ['maxHops', 'maxPaths'] as const,
    /** The paths as the tool runs them times the hop bound: a path counts at most one relationship per hop. */
    rowsAtMost: ((args) => {
      const ran = bounded(args) as { readonly maxHops: number; readonly maxPaths: number };
      return ran.maxPaths * ran.maxHops;
    }) satisfies NonNullable<HostTool['rowsAtMost']>,
    /** On a first read, the path limit is lowered to fit the rows left; a confirmed wait is never changed. */
    lowersToFit: { argument: 'maxPaths', rowsPerUnit: (args: Readonly<Record<string, unknown>>) => (bounded(args) as { readonly maxHops: number }).maxHops, effective: (args: Readonly<Record<string, unknown>>) => (bounded(args) as { readonly maxPaths: number }).maxPaths },
    clamps: [
      { argument: 'maxHops', ceiling: 'hops', max: limits.maxHops },
      { argument: 'maxPaths', ceiling: 'paths', max: limits.maxPaths },
    ] as const,
    wrap: (inner: ToolImplementation): ToolImplementation => withScopedEnds({
      ...inner,
      description: DESCRIPTION,
      run: async (args, ...rest) => {
        const inSource = [args.from, args.to].every((end) => isRecord(end) && end.sourceId === sourceId);
        if (!inSource || (typeof args.continuation === 'string' && !isHostResume())) return INVALID_ARGUMENTS;
        return inner.run(bounded(args), ...rest);
      },
    }, sourceId, ['from', 'to'], options.tokens),
    resolve: ((args) => resolveEnds(args, ['from', 'to'], options.tokens)) satisfies NonNullable<HostTool['resolve']>,
    parametersOf: ((args) => spec.toParameters(bounded(withSourceInEnds(args, sourceId, ['from', 'to'])))) satisfies NonNullable<HostTool['parametersOf']>,
    wait: ((args, result) => {
      const heavy = omittedOf(result).find((entry) => entry.code === 'heavy');
      if (heavy === undefined) return undefined;
      const limit = omittedOf(result).find((entry) => entry.code === 'continue-limit')?.count?.value;
      return { from: args.from, to: args.to, estimate: heavy.count, ...(limit === undefined ? {} : { continueLimit: limit }), relationshipTypes: used(args) };
    }) satisfies NonNullable<HostTool['wait']>,
    describe: ((args, result) => {
      if (result !== undefined && omittedOf(result).some((entry) => entry.code === 'heavy')) return [];
      const hops = typeof args.maxHops === 'number' ? args.maxHops : Math.min(PATHS_DEFAULT_MAX_HOPS, limits.maxHops);
      const paths = typeof args.maxPaths === 'number' ? args.maxPaths : Math.min(PATHS_DEFAULT_MAX_PATHS, limits.maxPaths);
      return [`Relationship types searched: ${used(args).join(', ')}.`, ...sentencesOf(result, hops, paths)];
    }) satisfies NonNullable<HostTool['describe']>,
    counts: ((args) => ({ relationshipTypes: used(args).length })) satisfies NonNullable<HostTool['counts']>,
  };
}
