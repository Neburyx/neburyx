import { askRunResultSchema, type AskRun, type AskRunInput, type AskRunScope, type ElementRefs, type ElementsScope, type GraphNode, type SourceElementsScope, type SummaryReading } from '@neburyx/contracts';
import type { GateClient } from '../gate-client.js';
import type { GateAnswer, GateOperation, GateReaderOptions, Projected } from '../gate-reader.js';

export const SOURCE = 'src-1';
export const NODE = { ref: { sourceId: SOURCE, entityType: 'Item', stableId: 'a-1' }, values: [] };
const EMPTY_REFS: ElementRefs = { entities: [], edges: [], aggregates: [], derived: [] };

export interface Calls {
  readonly log: string[];
  readonly runs: { scope: AskRunScope; input: AskRunInput; continuing: boolean }[];
  readonly elements: { scope: ElementsScope | SourceElementsScope; refs: ElementRefs }[];
}

export interface GateScript {
  run?: (input: AskRunInput) => Promise<AskRun> | AskRun;
  reading?: () => Promise<SummaryReading> | SummaryReading;
  sourceReadable?: () => Promise<void>;
  investigationReadable?: () => Promise<void>;
  omit?: ReadonlyArray<keyof GateClient>;
}

export const reading = (over: Partial<SummaryReading> = {}): SummaryReading => ({ nodes: [], edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'relationships' }, uncounted: 0, ...over });

/** A node as the product gives it, with one property that is masked or not. */
export const productNode = (id: string, property: { key: string; value?: string; masked: boolean } = { key: 'owner', value: 'Pat', masked: false }): GraphNode => ({
  ref: { sourceId: SOURCE, entityType: 'Item', stableId: id },
  display: { title: id, type: 'Item' },
  properties: [{ key: property.key, dataClass: 'text', masked: property.masked, ...(property.masked ? { maskedBy: 'request' as const } : { value: property.value }) }],
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});

const okRun: AskRun = { status: 'ok', result: askRunResultSchema.parse({ templateId: 'entity', result: productNode('a-1') }) };

/** A heavy answer of a template, parsed by the product's own schema. */
export const heavyRun: AskRun = {
  status: 'ok',
  result: askRunResultSchema.parse({ templateId: 'linked-entities', result: { status: 'heavy', templateId: 'linked-entities', templateVersion: '1', estimate: { quality: 'lowerBound', value: 1000, scope: 'matches' }, threshold: 1000, continueLimit: 25, notices: [], warnings: [] } }),
};

/** A gate client that records every call and answers as the script says. */
export function recordingGate(script: GateScript = {}): { gate: GateClient; calls: Calls } {
  const calls: Calls = { log: [], runs: [], elements: [] };
  const gate: GateClient = {
    runner: (scope) => ({
      async run(input, options) {
        calls.log.push('run');
        calls.runs.push({ scope, input, continuing: options?.continue === true });
        return script.run === undefined ? okRun : script.run(input);
      },
    }),
    readElements: async (scope, refs) => {
      calls.log.push('readElements');
      calls.elements.push({ scope, refs });
      return script.reading === undefined ? reading() : script.reading();
    },
    readSourceElements: async (scope, refs) => {
      calls.log.push('readSourceElements');
      calls.elements.push({ scope, refs });
      return script.reading === undefined ? reading() : script.reading();
    },
    sourceReadable: async () => {
      calls.log.push('sourceReadable');
      await script.sourceReadable?.();
    },
    investigationReadable: async () => {
      calls.log.push('investigationReadable');
      await script.investigationReadable?.();
    },
  };
  for (const key of script.omit ?? []) delete (gate as { -readonly [K in keyof GateClient]?: GateClient[K] })[key];
  return { gate, calls };
}

const closed = (properties: Record<string, unknown>, required: string[]): Record<string, unknown> => ({ type: 'object', properties, required, additionalProperties: false });
const ref = { type: 'object', properties: { entityType: { type: 'string' }, stableId: { type: 'string' } }, required: ['entityType', 'stableId'], additionalProperties: false };

const project = (answer: GateAnswer): Projected => ({
  elements: answer.kind === 'run' ? [NODE] : answer.reading.nodes.map((node) => ({ ref: node.ref, values: node.properties.map((property) => (property.masked ? { key: property.key, state: 'masked' as const } : property.value === undefined ? { key: property.key, state: 'unavailable' as const, ...(property.truncated === undefined ? {} : { truncated: property.truncated }) } : { key: property.key, state: 'present' as const, dataClass: 'text' as const, text: String(property.value), ...(property.truncated === undefined ? {} : { truncated: property.truncated }) })) })),
});

/** Synthetic operations, one for each way an operation reads: a template, a paged template, a file query of an intent, and an element read. */
export const operations = (over: Partial<Record<'entity' | 'expand' | 'linked' | 'file' | 'refs' | 'search', Partial<GateOperation>>> = {}): GateOperation[] => [
  { descriptor: { name: 'entity', version: '1.0.0', parameters: closed({ ref }, ['ref']) }, bound: { kind: 'single' }, bind: (p) => ({ kind: 'run', input: { templateId: 'entity', params: p } }), project, ...over.entity },
  {
    descriptor: { name: 'expand', version: '1.0.0', parameters: closed({ ref, limit: { type: 'integer' } }, ['ref']) },
    bound: { kind: 'page-limit', parameter: 'limit', max: 50, fallback: 25 },
    bind: (p) => ({ kind: 'run', input: { templateId: 'expand', params: p } }),
    project,
    ...over.expand,
  },
  {
    descriptor: { name: 'linked', version: '1.0.0', parameters: closed({ ref, limit: { type: 'integer' } }, ['ref']) },
    bound: { kind: 'page-limit', parameter: 'limit', max: 50, fallback: 25 },
    resumable: true,
    bind: (p) => ({ kind: 'run', input: { templateId: 'linked-entities', params: p } }),
    project,
    ...over.linked,
  },
  { descriptor: { name: 'by_name', version: '1.0.0', parameters: closed({ name: { type: 'string' } }, ['name']) }, bound: { kind: 'file-query', maxPage: 100 }, bind: (p) => ({ kind: 'run', input: { fileQuery: { intent: 'by-name', values: { name: String(p.name) } } } }), project, ...over.file },
  { descriptor: { name: 'elements', version: '1.0.0', parameters: closed({ ids: { type: 'array', items: { type: 'string' } } }, ['ids']) }, bound: { kind: 'refs', max: 3 }, bind: (p) => ({ kind: 'elements', refs: { ...EMPTY_REFS, entities: (p.ids as string[]).map((id) => ({ sourceId: SOURCE, entityType: 'Item', stableId: id })) } }), project, ...over.refs },
  { descriptor: { name: 'search', version: '1.0.0', parameters: closed({ value: { type: 'string' }, limit: { type: 'integer' } }, ['value']) }, bound: { kind: 'page-limit', parameter: 'limit', max: 50, fallback: 25 }, bind: (p) => ({ kind: 'run', input: { templateId: 'search', params: { entityTypes: ['Item'], text: p.value } } }), project, ...over.search },
];

export const optionsOf = (gate: GateClient, over: Partial<GateReaderOptions> = {}): GateReaderOptions => ({ gate, binding: { sourceId: SOURCE, mask: false }, operations: operations(), ...over });
export const never = new AbortController().signal;

/** One of the synthetic operations by name. */
export function operationNamed(name: 'entity' | 'expand' | 'linked' | 'by_name' | 'elements' | 'search'): GateOperation {
  const found = operations().find((operation) => operation.descriptor.name === name);
  if (found === undefined) throw new Error(`no synthetic operation ${name}`);
  return found;
}
