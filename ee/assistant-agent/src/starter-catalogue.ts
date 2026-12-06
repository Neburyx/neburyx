import './tracing-guard-load.js';
import type { ToolImplementation } from '@neburyx-kit/agent-kit';
import type { AskSearchableType, AuditSink, TypeDescriptions } from '@neburyx/contracts';
import type { GateOperation } from '@neburyx/ee-ai-runtime';
import type { HostTool, createHostDispatch } from './host-dispatch.js';
import { createCoverageStore } from './starter-coverage.js';
import { expandNamesOf, expandTool } from './starter-expand.js';
import type { TurnTokens } from './starter-ends.js';
import { createEvidenceStore, getElementsOperation, getElementsTool } from './starter-get-elements.js';
import { searchEntitiesTool } from './starter-search-entities.js';

type Dispatch = ReturnType<typeof createHostDispatch>;

/**
 * The starter read tools of one turn, built once from the capability of the gate: the three tools over one coverage store (so no two tools cite the same key) and one evidence store. It is made in two phases because the dispatch is made from
 * the operations the tools read through: `operations` and `bindings` go to the dispatch's options, and `install(dispatch)` then adds each tool under the name the kit's spec gives it. A tool the mapping gives nothing for (no
 * searchable property, no neighbour type or relationship type) is not built, so it is never offered.
 */
export function createStarterCatalogue(options: {
  readonly sourceId: string;
  readonly searchable: readonly AskSearchableType[];
  readonly descriptions: TypeDescriptions | undefined;
  readonly durable: () => AuditSink | undefined;
  readonly sourcePage: number;
  readonly search: { readonly pageSize: number; readonly maxPages: number };
  /** The turn's one token table: with it the `expand` tool takes an end named by a key of this turn. */
  readonly tokens?: TurnTokens;
}) {
  const coverage = createCoverageStore(options.durable);
  const evidence = createEvidenceStore(options.durable);
  const search = searchEntitiesTool({ types: options.searchable, record: coverage.record, ...options.search });
  const expand = expandTool({ sourceId: options.sourceId, names: expandNamesOf(options.descriptions), record: coverage.record, pageSize: Math.max(1, Math.floor(options.sourcePage)), ...(options.tokens === undefined ? {} : { tokens: options.tokens }) });
  const elements = getElementsTool({ sourceId: options.sourceId, record: evidence.record });
  const operations: GateOperation[] = [getElementsOperation(), ...(search === undefined ? [] : [search.operation]), ...(expand === undefined ? [] : [expand.operation])];
  const bindings: Record<string, { operation: string }> = {
    get_elements: { operation: 'get_elements' },
    ...(search === undefined ? {} : { search_entities: { operation: 'search_entities' } }),
    ...(expand === undefined ? {} : { expand: { operation: 'expand_neighbours' } }),
  };
  const entries: readonly { readonly name: string; readonly spec: Parameters<Dispatch['readTool']>[0]; readonly operation: string; readonly wrap: (implementation: ToolImplementation) => ToolImplementation; readonly rowsAtMost: NonNullable<HostTool['rowsAtMost']>; readonly resolve?: HostTool['resolve']; readonly counts?: HostTool['counts']; readonly names?: HostTool['names']; readonly reads?: number }[] = [
    { name: 'get_elements', spec: elements.spec, operation: 'get_elements', wrap: elements.wrap, rowsAtMost: elements.rowsAtMost, counts: elements.counts },
    ...(search === undefined ? [] : [{ name: 'search_entities', spec: search.spec, operation: 'search_entities', wrap: search.wrap, rowsAtMost: search.rowsAtMost, counts: search.counts, names: search.names, reads: search.reads }]),
    ...(expand === undefined ? [] : [{ name: 'expand', spec: expand.spec, operation: 'expand_neighbours', wrap: expand.wrap, rowsAtMost: expand.rowsAtMost, resolve: expand.resolve, counts: expand.counts, names: expand.names, reads: expand.reads }]),
  ];
  return {
    operations,
    bindings,
    coverage,
    evidence,
    /** The tools of the catalogue as the host holds them, by the name each is offered under, read from the dispatch. */
    build(dispatch: Dispatch): Readonly<Record<string, HostTool>> {
      const built: Record<string, HostTool> = {};
      for (const entry of entries) {
        const implementation = dispatch.readTool(entry.spec);
        if (implementation === undefined) continue;
        built[entry.name] = { implementation: entry.wrap(implementation), kind: 'read', operation: entry.operation, rowsAtMost: entry.rowsAtMost, ...(entry.resolve === undefined ? {} : { resolve: entry.resolve }), ...(entry.counts === undefined ? {} : { counts: entry.counts }), ...(entry.names === undefined ? {} : { names: entry.names }), ...(entry.reads === undefined ? {} : { reads: entry.reads }) };
      }
      return built;
    },
    /** Adds each built tool to the dispatch and returns the names the model is offered, as the dispatch reports them: the name a tool is offered under (an alias where the name rule gave one) and none for a tool the rule left out. */
    install(dispatch: Dispatch, starter: Parameters<Dispatch['addTool']>[1] = {}): readonly string[] {
      for (const tool of Object.values(this.build(dispatch))) dispatch.addTool(tool, starter);
      return dispatch.entries().flatMap((entry) => (entry.origin === 'starter' && entry.offeredName !== undefined ? [entry.offeredName] : []));
    },
  };
}
