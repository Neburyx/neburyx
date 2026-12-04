import './tracing-guard-load.js';
import { PATHS_DEFAULT_MAX_HOPS, PATHS_DEFAULT_MAX_PATHS, pathsOperationFor, type ToolImplementation } from '@neburyx-kit/agent-kit';
import type { ElementRef, ReadResult, ToolResult } from '@neburyx-kit/contracts';
import { PATHS_HOPS_MAX, PATHS_RESULTS_MAX, type GraphEdge, type GraphNode, type PathsResponse } from '@neburyx/contracts';
import type { GateOperation } from '@neburyx/ee-ai-runtime';
import type { HostTool } from './host-dispatch.js';
import { edgeElement, edgeKeyOf, entityKey, nodeElement } from './starter-get-elements.js';
import { pathToolSpec } from './starter-specs.js';

type Element = Extract<ReadResult, { status: 'ok' }>['elements'][number];
type EdgeRef = Extract<Element, { from: unknown }>['ref'];

/** The code of the omission for gate paths that cannot be made into references the library accepts; they are counted, never lost silently. */
export const PATHS_NOT_SHOWN_CODE = 'paths-not-shown';
const INVALID_ARGUMENTS: ToolResult = { status: 'failed', code: 'invalid-arguments' };
const DEFAULT_PATHS = 10;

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
      return {
        elements: [...elements.values()],
        data: { paths },
        ...(dropped > 0 ? { notRead: [{ code: PATHS_NOT_SHOWN_CODE, count: { quality: 'exact' as const, value: dropped, scope: 'page' } }] } : {}),
      };
    },
  };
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
export function findPathsTool(options: { readonly sourceId: string; readonly relationshipTypes: readonly string[]; readonly limits: PathLimits; readonly record: (coverage: Parameters<NonNullable<Parameters<typeof pathToolSpec>[0]>['recordCoverage']>[0]) => string }) {
  const { sourceId, relationshipTypes } = options;
  const limits = effective(options.limits);
  const used = (args: Readonly<Record<string, unknown>>): readonly string[] => (Array.isArray(args.relationshipTypes) && args.relationshipTypes.length > 0 ? (args.relationshipTypes as string[]) : relationshipTypes);
  return {
    spec: pathToolSpec({ recordCoverage: options.record, relationshipTypes }),
    operation: 'find_paths_between',
    clamps: [
      { argument: 'maxHops', ceiling: 'hops', max: limits.maxHops },
      { argument: 'maxPaths', ceiling: 'paths', max: limits.maxPaths },
    ] as const,
    wrap: (inner: ToolImplementation): ToolImplementation => ({
      ...inner,
      run: (args, ...rest) => {
        const inSource = [args.from, args.to].every((end) => isRecord(end) && end.sourceId === sourceId);
        if (!inSource || typeof args.continuation === 'string') return Promise.resolve(INVALID_ARGUMENTS);
        const bounded = { ...args, maxHops: args.maxHops ?? Math.min(PATHS_DEFAULT_MAX_HOPS, limits.maxHops), maxPaths: args.maxPaths ?? Math.min(PATHS_DEFAULT_MAX_PATHS, limits.maxPaths) };
        return inner.run(bounded, ...rest);
      },
    }),
    describe: ((args) => [`Relationship types searched: ${used(args).join(', ')}.`]) satisfies NonNullable<HostTool['describe']>,
    counts: ((args) => ({ relationshipTypes: used(args).length })) satisfies NonNullable<HostTool['counts']>,
  };
}
