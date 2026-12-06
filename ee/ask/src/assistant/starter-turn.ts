import { createHostDispatch, type AgentTool, type CeilingLimits, type HostCeilings, type HostTool } from '@neburyx/ee-assistant-agent';
import type { AuditSink, ElementRefs } from '@neburyx/contracts';
import type { GateOperation } from '@neburyx/ee-ai-runtime';
import { z } from 'zod';
import type { StepScope } from './tool-step.js';
import type { AssembledText } from '../case-summary/assemble.js';
import { listedElements } from '../summary/index.js';
import type { ReadDone } from './tool-answer.js';

/** What a caller gives the turn to offer starter tools: the tools for the turn's source and mapping, the gate operations they read through, and the ceilings the server allows beyond the turn's own steps and rows. */
export interface StarterOffer {
  readonly tools: (scope: StepScope) => readonly HostTool[];
  readonly operations: (scope: StepScope) => readonly GateOperation[];
  readonly ceilings: (sourceId: string) => HostCeilings;
  readonly limits: CeilingLimits;
  /** The operation each read tool is bound to, by tool name. */
  readonly bindings?: NonNullable<Parameters<typeof createHostDispatch>[0]['bindings']>;
  /** The read tools, which the dispatch builds over its own reader (a read tool is made by the dispatch it runs through): each with the wrapper and the counts it brings. */
  readonly reads?: (scope: StepScope) => readonly { readonly spec: ReadToolSpec; readonly wrap?: (implementation: ToolImplementation) => ToolImplementation; readonly counts?: HostTool['counts']; readonly rowsAtMost?: HostTool['rowsAtMost']; readonly operation: string }[];
  /** Installs the analysis tools on the turn's dispatch, over what the turn holds when a tool is called; absent, or where the turn cannot read an input, none is installed. */
  readonly analysis?: (parts: { readonly scope: StepScope; readonly dispatch: ReturnType<typeof createHostDispatch>; readonly held: HeldInput }) => void;
}

/** What the turn holds when an analysis is called: the references of the reads it holds (after any trim), and the keys of the view once the turn has read it. */
export interface HeldInput {
  readonly refs: () => ElementRefs;
  readonly viewKeys: () => readonly string[];
}

type ReadToolSpec = Parameters<ReturnType<typeof createHostDispatch>['readTool']>[0];
type ToolImplementation = HostTool['implementation'];
type Ledger = NonNullable<Parameters<typeof createHostDispatch>[0]['ledger']>;

/** One starter tool as the loop offers it: the name the model sees, and the kind its step event carries. */
interface OfferedStarter {
  readonly agent: Pick<AgentTool, 'name' | 'description' | 'schema'>;
  readonly kind: HostTool['kind'];
}

export interface StarterTurn {
  readonly dispatch: ReturnType<typeof createHostDispatch>;
  /** The most elements one call may name: the tool's own maximum, or the references the server allows a step when that is fewer. */
  readonly maxKeys: number;
  readonly offered: readonly OfferedStarter[];
}

/**
 * The host dispatch of the turn's starter tools, bound to the turn's source, investigation, mask, trace and abort signal and to the turn's ledger, so that product, screening and starter steps are one sequence of events. The turn's steps and rows are
 * the dispatch's run ceilings, so the three share `maxSteps` and `rowsAllowed`. A name a product tool or a folder intent holds is left out, not aliased.
 */
export function createStarterTurn(parts: {
  readonly offer: StarterOffer;
  readonly scope: StepScope;
  readonly request: StepScope['request'];
  readonly deadline: AbortSignal;
  readonly ledger: Ledger;
  readonly durable: () => AuditSink | undefined;
  readonly settings: { readonly maxSteps: number; readonly rowsAllowed?: number };
  readonly product: () => { readonly steps: number; readonly rows: number };
  readonly reserved: readonly string[];
  readonly held: HeldInput;
}): StarterTurn | undefined {
  const { offer, scope, settings } = parts;
  const plain = offer.tools(scope);
  const readSpecs = offer.reads?.(scope) ?? [];
  if (plain.length + readSpecs.length === 0 && offer.analysis === undefined) return undefined;
  const ceilings: HostCeilings = { ...offer.ceilings(scope.sourceId), steps: settings.maxSteps, ...(settings.rowsAllowed === undefined ? {} : { rows: settings.rowsAllowed }) };
  const dispatch = createHostDispatch({
    request: parts.request,
    scope: { sourceId: scope.sourceId, ...(scope.investigationId === undefined ? {} : { investigationId: scope.investigationId }), mask: scope.mask },
    durable: parts.durable,
    ceilings,
    limits: offer.limits,
    deadline: parts.deadline,
    operations: offer.operations(scope),
    ...(offer.bindings === undefined ? {} : { bindings: offer.bindings }),
    reserved: parts.reserved,
    ledger: parts.ledger,
    runCeilings: { steps: settings.maxSteps, ...(settings.rowsAllowed === undefined ? {} : { rows: settings.rowsAllowed }) },
    usage: () => ({ ...parts.product(), reads: 0 }),
  });
  const built: HostTool[] = readSpecs.flatMap((read) => {
    const implementation = dispatch.readTool(read.spec);
    return implementation === undefined ? [] : [{ implementation: read.wrap?.(implementation) ?? implementation, kind: 'read' as const, operation: read.operation, ...(read.counts === undefined ? {} : { counts: read.counts }), ...(read.rowsAtMost === undefined ? {} : { rowsAtMost: read.rowsAtMost }) }];
  });
  const tools = [...plain, ...built];
  const kinds = new Map<string, HostTool['kind']>();
  for (const tool of tools) {
    const before = new Set(dispatch.offers().map((entry) => entry.name));
    if (!dispatch.addTool(tool, { onCollision: 'omit' })) continue;
    for (const entry of dispatch.offers()) if (!before.has(entry.name)) kinds.set(entry.name, tool.kind);
  }
  if (offer.analysis !== undefined) {
    const before = new Set(dispatch.offers().map((entry) => entry.name));
    offer.analysis({ scope, dispatch, held: parts.held });
    for (const entry of dispatch.offers()) if (!before.has(entry.name)) kinds.set(entry.name, 'analysis');
  }
  const offered = dispatch.offers().flatMap((entry) => {
    const kind = kinds.get(entry.name);
    return kind === undefined ? [] : [{ agent: { name: entry.name, description: entry.description, schema: entry.schema }, kind }];
  });
  return offered.length === 0 ? undefined : { dispatch, offered, maxKeys: Math.min(KEYED_ELEMENTS_MAX, ceilings.references) };
}

/** The tool that reads elements by reference: the model names them by the keys of the latest lines, and the turn writes the references. */
export const KEYED_ELEMENTS_TOOL = 'get_elements';
const KEYED_ELEMENTS_MAX = 25;
/** The schema of the keyed call for the most keys one call may name. */
export const keyedElementsSchema = (max: number) => z.strictObject({ keys: z.array(z.string().min(1)).min(1).max(max) });
export const KEYED_ELEMENTS_DESCRIPTION = 'Reads the elements named by the keys of the latest lines (such as n1 or r2), with their property values as the source holds them, masked as asked. Use it for the elements of the lines when a line does not show what you need. Only the keys of the latest result are read.';
/** The label of a starter tool in its read line and step line. */
export const STARTER_LABELS: Readonly<Record<string, string>> = { [KEYED_ELEMENTS_TOOL]: 'elements by key', find_cycles: 'cycles', rank_and_group: 'ranking and groups', flow_summary: 'flow of value', shared_identifiers: 'shared identifiers' };

/** The arguments of the tool for the keys the model named: the entities and the relationships of the latest lines, and how many keys name a relationship of a form the tool cannot be asked for (a derived one). A key that names no line is left out, and a call that names none reaches the dispatch with no reference, which refuses it as it refuses any call. */
export function elementsOfKeys(keys: unknown, held: AssembledText['keys']): { readonly args: Record<string, unknown>; readonly unreadable: number } {
  const entities: unknown[] = [];
  const relationships: unknown[] = [];
  let unreadable = 0;
  for (const key of Array.isArray(keys) ? keys : []) {
    const found = typeof key === 'string' ? held.get(key) : undefined;
    if (found === undefined) continue;
    const { ref } = found;
    if ('entityType' in ref) entities.push(ref);
    else if ('stableId' in ref) relationships.push({ form: 'stored', ...ref });
    else if ('aggregate' in ref) relationships.push({ form: 'aggregate', sourceId: ref.sourceId, ...ref.aggregate });
    else unreadable += 1;
  }
  return { args: { ...(entities.length === 0 ? {} : { entities }), ...(relationships.length === 0 ? {} : { relationships }) }, unreadable };
}

/**
 * What the model reads of an analysis that gave no finding to list: a sentence of the product with the result's code, never the result's own text. A stop of the turn is said to be one, never a limit of the analysis; the step's own sentences follow, and only they may carry the input's size.
 */
export function analysisSentenceOf(text: string, outcome: string): string {
  if (outcome === 'cancelled') return 'Not analysed: the turn was cancelled while the analysis ran. Nothing was found or ruled out.';
  if (outcome === 'deadline') return 'Not analysed: the turn ran out of time while the analysis ran. Nothing was found or ruled out.';
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && 'status' in parsed && typeof parsed.status === 'string') {
      const code = 'code' in parsed && typeof parsed.code === 'string' && /^[a-z0-9-]{1,60}$/.test(parsed.code) ? ` (${parsed.code})` : '';
      if (parsed.status === 'refused') return `Not analysed: the analysis was refused${code}. Nothing was found or ruled out.`;
      if (parsed.status === 'denied') return `Not analysed: you may not read the input${code}. Nothing was found or ruled out.`;
      if (parsed.status === 'failed') return `Not analysed: the analysis failed${code}. Nothing was found or ruled out.`;
    }
  } catch {
    // not a result: the sentence below
  }
  return 'Not analysed: the result could not be used. Nothing was found or ruled out.';
}

/** What the model reads of a result that holds no element to list: a sentence of the product, never the result's own text. A refusal or failure keeps only the library's code, which holds no value. */
export function starterSentenceOf(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && 'status' in parsed && typeof parsed.status === 'string') {
      const code = 'code' in parsed && typeof parsed.code === 'string' && /^[a-z0-9-]{1,60}$/.test(parsed.code) ? ` (${parsed.code})` : '';
      if (parsed.status === 'refused') return `Not read: the read was refused${code}. Nothing was read.`;
      if (parsed.status === 'denied') return `Not read: you may not read these elements${code}. Nothing was read.`;
      if (parsed.status === 'failed') return `Not read: the read failed${code}. Nothing was read.`;
    }
  } catch {
    // not a result: the sentence below
  }
  return 'Not read: the result could not be used. Nothing was read.';
}

/** The references of the elements the reads list, each once: the product reads' and the starter reads' that list elements. An analysis lists none, and notes, a summary and a typology are no read of the source. */
export function heldRefsOf(reads: readonly ReadDone[]): ElementRefs {
  const refs: { entities: ElementRefs['entities'][number][]; edges: ElementRefs['edges'][number][]; aggregates: ElementRefs['aggregates'][number][]; derived: ElementRefs['derived'][number][] } = { entities: [], edges: [], aggregates: [], derived: [] };
  const seen = new Set<string>();
  for (const read of reads) {
    const listed = read.result !== undefined ? listedElements(read.result) : read.starter?.kind === 'elements' ? read.starter.listed : undefined;
    for (const [id, item] of listed ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const ref = item.element;
      if ('entityType' in ref) refs.entities.push(ref);
      else if ('aggregate' in ref) refs.aggregates.push(ref);
      else if ('derived' in ref) refs.derived.push(ref);
      else refs.edges.push(ref);
    }
  }
  return refs;
}
