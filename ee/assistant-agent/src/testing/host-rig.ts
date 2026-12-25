import { GET_ELEMENTS_DESCRIPTOR, GET_ELEMENTS_OPERATION, type ReadToolSpec, type ToolImplementation } from '@neburyx-kit/agent-kit';
import { z } from 'zod';
import type { AskRun, AskRunInput, AskRunScope, AskRunner, AuditEvent, AuditSink, ElementRefs, ElementsScope, ExtensionRequest, GraphNode, SummaryReading } from '@neburyx/contracts';
import type { GateOperation } from '@neburyx/ee-ai-runtime';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import type { CeilingLimits, HostCeilings } from '../host-ceilings.js';
import { createHostDispatch, type HostDispatchOptions, type HostTool } from '../host-dispatch.js';

export const SOURCE = 'src-1';
export const INVESTIGATION = 'inv-1';
export const PERSON = 'person-1';

export const node = (id: string, masked = false): GraphNode => ({
  ref: { sourceId: SOURCE, entityType: 'Item', stableId: id },
  display: { title: id, type: 'Item' },
  properties: [{ key: 'label', dataClass: 'text', masked, ...(masked ? { maskedBy: 'request' as const } : { value: 'Pat' }) }],
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});

export const reading = (nodes: readonly GraphNode[] = [], over: Partial<SummaryReading> = {}): SummaryReading => ({ nodes: [...nodes], edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'relationships' }, uncounted: 0, ...over });

interface Calls {
  readonly readElements: { scope: ElementsScope; refs: ElementRefs }[];
  readonly checks: string[];
  readonly runs: AskRunInput[];
  /** For each run, whether the gate was asked to continue a heavy run. */
  readonly continuing: boolean[];
  readonly runner: string[];
}

export interface RigScript {
  readonly reading?: (refs: ElementRefs) => Promise<SummaryReading> | SummaryReading;
  readonly investigationReadable?: () => Promise<void>;
  readonly sourceReadable?: () => Promise<void>;
  readonly signal?: AbortSignal;
  /** The trace of the request, and so of every step event; absent, a fixed one. */
  readonly traceId?: string;
  /** What the gate's runner answers to a template run; absent, the rig has no runner. */
  readonly run?: (input: AskRunInput, options?: { readonly continue?: boolean }) => Promise<AskRun> | AskRun;
  /** The runner of the request's gate, for a starter tool that runs a search or an expansion; each call it makes is recorded in `calls.runner`. */
  readonly runner?: (scope: AskRunScope, record: (call: string) => void) => Partial<AskRunner>;
}

const refsOf = (parameters: Readonly<Record<string, unknown>>): ElementRefs => {
  const entities = Array.isArray(parameters.entities) ? parameters.entities : [];
  return { entities: entities.flatMap((entity) => (typeof entity === 'object' && entity !== null && 'entityType' in entity && 'stableId' in entity && typeof entity.entityType === 'string' && typeof entity.stableId === 'string' ? [{ sourceId: SOURCE, entityType: entity.entityType, stableId: entity.stableId }] : [])), edges: [], aggregates: [], derived: [] };
};

const getElementsOperation: GateOperation = {
  descriptor: GET_ELEMENTS_OPERATION,
  bound: { kind: 'refs', max: 25 },
  bind: (parameters) => ({ kind: 'elements', refs: refsOf(parameters) }),
  project: (answer) => ({
    elements: answer.kind === 'elements' ? answer.reading.nodes.map((entity) => ({ ref: entity.ref, values: entity.properties.map((property) => (property.masked ? { key: property.key, state: 'masked' as const } : property.value === undefined ? { key: property.key, state: 'unavailable' as const, ...(property.truncated === undefined ? {} : { truncated: property.truncated }) } : { key: property.key, state: 'present' as const, dataClass: 'text' as const, text: String(property.value), ...(property.truncated === undefined ? {} : { truncated: property.truncated }) })) })) : [],
    retrieved: { quality: 'exact', value: answer.kind === 'elements' ? answer.reading.nodes.length : 0, scope: 'page' },
    scope: 'page',
  }),
};

const LIMITS: CeilingLimits = {
  steps: { setting: 'STEPS', max: 12 },
  pages: { setting: 'PAGES', max: 20 },
  references: { setting: 'REFERENCES', max: 100 },
  concurrentReads: { setting: 'CONCURRENT', max: 2 },
  hops: { setting: 'HOPS', max: 4 },
  rows: { setting: 'ROWS' },
};

const referenceSchema = z.strictObject({ sourceId: z.string().min(1), entityType: z.string().min(1), stableId: z.string().min(1) });
const itemsArguments = z.strictObject({ entities: z.array(referenceSchema).max(25).optional(), relationships: z.array(z.never()).max(0).optional() }).superRefine((value, context) => {
  if ((value.entities?.length ?? 0) === 0) context.addIssue({ code: 'custom', message: 'no reference' });
});

/** A read tool of the rig, defined here: the entities named by reference come back with the coverage the gate gave them. */
export const itemsSpec: ReadToolSpec = {
  descriptor: GET_ELEMENTS_DESCRIPTOR,
  description: 'Fetches entities by reference.',
  schema: itemsArguments,
  toParameters: (args) => ({ entities: itemsArguments.parse(args).entities ?? [], relationships: [] }),
  toResult: (read) => {
    const listed = read.elements.map((element) => element.ref);
    const base = { output: { nodes: read.elements, edges: [] }, citations: [{ kind: 'read' as const, key: 'r1' }, { kind: 'coverage' as const, key: 'c1' }, ...listed.map((reference) => ({ kind: 'element' as const, ref: reference }))], coverage: read.coverage };
    if (read.status === 'partial') return { status: 'partial', ...base, omitted: read.notRead };
    return read.continuation === undefined ? { status: 'ok', ...base } : { status: 'partial', ...base, omitted: [{ code: 'more-available' }] };
  },
};

/** The rows the rig's own read can return: one for each entity it is asked for. */
const itemsRows = (args: Readonly<Record<string, unknown>>): number => (Array.isArray(args.entities) ? args.entities.length : 0);

/** A request whose gate records every call, a durable writer that keeps each event (or refuses), and the tools of the rig. */
export function hostRig(script: RigScript = {}, over: Partial<HostDispatchOptions> = {}, writer: 'ok' | 'rejects' | 'none' = 'ok', starter?: { readonly spec: ReadToolSpec; readonly operation?: string; readonly clamps?: HostTool['clamps']; readonly countFields?: HostTool['countFields']; readonly rowsAtMost?: HostTool['rowsAtMost']; readonly lowersToFit?: HostTool['lowersToFit']; readonly describe?: HostTool['describe']; readonly wait?: HostTool['wait']; readonly parametersOf?: HostTool['parametersOf']; readonly resolve?: HostTool['resolve']; readonly counts?: HostTool['counts']; readonly names?: HostTool['names']; readonly reads?: HostTool['reads']; readonly keysPerPage?: HostTool['keysPerPage']; readonly findings?: HostTool['findings']; readonly wrap?: (implementation: ToolImplementation) => ToolImplementation }) {
  const events: AuditEvent[] = [];
  const calls: Calls = { readElements: [], checks: [], runs: [], continuing: [], runner: [] };
  const sink: AuditSink = checkedAuditSink<AuditSink>({
    record: async (event) => {
      if (writer === 'rejects') throw new Error('down');
      events.push(event);
    },
  });
  const request = {
    principalId: PERSON,
    principalRole: 'investigator',
    previewOn: true,
    traceId: script.traceId ?? 'tr-1',
    signal: script.signal ?? new AbortController().signal,
    audit: checkedAuditSink({ record: async () => undefined }),
    askSourceReadable: async () => {
      calls.checks.push('source');
      await script.sourceReadable?.();
    },
    investigationReadable: async () => {
      calls.checks.push('investigation');
      await script.investigationReadable?.();
    },
    ...(script.runner !== undefined
      ? { askRunner: (scope: AskRunScope) => script.runner?.(scope, (call) => calls.runner.push(call)) }
      : script.run === undefined
        ? {}
        : {
            askRunner: () => ({
              run: async (input: AskRunInput, runOptions?: { readonly continue?: boolean }) => {
                calls.runs.push(input);
                calls.continuing.push(runOptions?.continue === true);
                return (script.run as NonNullable<RigScript['run']>)(input, runOptions);
              },
            }),
          }),
    readElements: async (scope: ElementsScope, refs: ElementRefs) => {
      calls.readElements.push({ scope, refs });
      const read = Promise.resolve(script.reading === undefined ? reading(refs.entities.map((entity) => node(entity.stableId))) : script.reading(refs));
      const stop = scope.signal;
      if (stop === undefined) return read;
      return Promise.race([read, new Promise<never>((_resolve, reject) => stop.addEventListener('abort', () => reject(stop.reason), { once: true }))]);
    },
  } as unknown as ExtensionRequest;
  const ceilings: HostCeilings = { steps: 4, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4 };
  let counter = 0;
  const dispatch = createHostDispatch({
    request,
    scope: { sourceId: SOURCE, investigationId: INVESTIGATION, mask: true },
    durable: () => (writer === 'none' ? undefined : sink),
    ceilings,
    limits: LIMITS,
    operations: [getElementsOperation],
    bindings: { get_elements: { operation: 'get_elements' } },
    newId: () => `id-${(counter += 1)}`,
    ...over,
  });
  const implementation = dispatch.readTool(starter?.spec ?? itemsSpec);
  const tool: HostTool | undefined = implementation === undefined ? undefined : { implementation: starter?.wrap?.(implementation) ?? implementation, kind: 'read', operation: starter?.operation ?? 'get_elements', rowsAtMost: starter?.rowsAtMost ?? itemsRows, ...(starter?.lowersToFit === undefined ? {} : { lowersToFit: starter.lowersToFit }), ...(starter?.counts === undefined ? {} : { counts: starter.counts }), ...(starter?.names === undefined ? {} : { names: starter.names }), ...(starter?.reads === undefined ? {} : { reads: starter.reads }), ...(starter?.keysPerPage === undefined ? {} : { keysPerPage: starter.keysPerPage }), ...(starter?.findings === undefined ? {} : { findings: starter.findings }), ...(starter?.clamps === undefined ? {} : { clamps: starter.clamps }), ...(starter?.countFields === undefined ? {} : { countFields: starter.countFields }), ...(starter?.describe === undefined ? {} : { describe: starter.describe }), ...(starter?.wait === undefined ? {} : { wait: starter.wait }), ...(starter?.parametersOf === undefined ? {} : { parametersOf: starter.parametersOf }), ...(starter?.resolve === undefined ? {} : { resolve: starter.resolve }) };
  if (tool !== undefined) dispatch.addTool(tool);
  return { dispatch, events, calls, request };
}

export const ELEMENT = { sourceId: SOURCE, entityType: 'Item', stableId: 'a-1' };

/** A test-only analysis tool: it counts the keys and the limit it is given, and records what reached it. */
export function keysTool(seen: Record<string, unknown>[] = []): HostTool {
  return {
    kind: 'analysis',
    implementation: {
      descriptor: {
        name: 'count_keys',
        version: '1.0.0',
        kind: 'analysis',
        costClass: 'low',
        inputSchema: { type: 'object', properties: { keys: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 100 }, limit: { type: 'integer', minimum: 1, maximum: 100 } }, required: ['keys'], additionalProperties: false },
        outputSchema: { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'], additionalProperties: false },
      },
      description: 'Counts the keys it is given.',
      schema: z.strictObject({ keys: z.array(z.string().min(1)).max(100), limit: z.number().int().min(1).max(100).optional() }),
      run: async (args) => {
        seen.push({ ...args });
        return { status: 'ok', output: { count: Array.isArray(args.keys) ? args.keys.length : 0 }, citations: [{ kind: 'element', ref: { sourceId: SOURCE, entityType: 'Item', stableId: 'a-1' } }] };
      },
    },
  };
}
