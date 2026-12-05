import { createHostDispatch, type AgentTool, type CeilingLimits, type HostCeilings, type HostTool } from '@neburyx/ee-assistant-agent';
import type { AuditSink } from '@neburyx/contracts';
import type { GateOperation } from '@neburyx/ee-ai-runtime';
import { z } from 'zod';
import type { StepScope } from './tool-step.js';
import type { AssembledText } from '../case-summary/assemble.js';

/** What a caller gives the turn to offer starter tools: the tools for the turn's source and mapping, the gate operations they read through, and the ceilings the server allows beyond the turn's own steps and rows. */
export interface StarterOffer {
  readonly tools: (scope: StepScope) => readonly HostTool[];
  readonly operations: (scope: StepScope) => readonly GateOperation[];
  readonly ceilings: (sourceId: string) => HostCeilings;
  readonly limits: CeilingLimits;
  /** The operation each read tool is bound to, by tool name. */
  readonly bindings?: NonNullable<Parameters<typeof createHostDispatch>[0]['bindings']>;
  /** The read tools, which the dispatch builds over its own reader (a read tool is made by the dispatch it runs through): each with the wrapper and the counts it brings. */
  readonly reads?: (scope: StepScope) => readonly { readonly spec: ReadToolSpec; readonly wrap?: (implementation: ToolImplementation) => ToolImplementation; readonly counts?: HostTool['counts']; readonly operation: string }[];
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
  readonly offered: readonly OfferedStarter[];
}

/**
 * The one host dispatch of a turn that has a ledger, bound to the turn's source, investigation, mask, trace and abort signal and to the turn's ledger, so that the product steps and the starter steps are one sequence of
 * events. The turn's steps and rows are the dispatch's run usage, and the run ceilings are the turn's own, so a starter step and a product step share `maxSteps` and `rowsAllowed` in either order. A name a product tool or a
 * folder intent holds is never offered (left out, not aliased): the product tool keeps its name and implementation.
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
}): StarterTurn | undefined {
  const { offer, scope, settings } = parts;
  const plain = offer.tools(scope);
  const readSpecs = offer.reads?.(scope) ?? [];
  if (plain.length + readSpecs.length === 0) return undefined;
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
    return implementation === undefined ? [] : [{ implementation: read.wrap?.(implementation) ?? implementation, kind: 'read' as const, operation: read.operation, ...(read.counts === undefined ? {} : { counts: read.counts }) }];
  });
  const tools = [...plain, ...built];
  const kinds = new Map<string, HostTool['kind']>();
  for (const tool of tools) {
    const before = new Set(dispatch.offers().map((entry) => entry.name));
    if (!dispatch.addTool(tool, { onCollision: 'omit' })) continue;
    for (const entry of dispatch.offers()) if (!before.has(entry.name)) kinds.set(entry.name, tool.kind);
  }
  const offered = dispatch.offers().flatMap((entry) => {
    const kind = kinds.get(entry.name);
    return kind === undefined ? [] : [{ agent: { name: entry.name, description: entry.description, schema: entry.schema }, kind }];
  });
  return offered.length === 0 ? undefined : { dispatch, offered };
}

/** The tool that reads elements by reference: the model names them by the keys of the latest lines, and the turn writes the references. */
export const KEYED_ELEMENTS_TOOL = 'get_elements';
export const KEYED_ELEMENTS_SCHEMA = z.strictObject({ keys: z.array(z.string().min(1)).min(1).max(25) });
export const KEYED_ELEMENTS_DESCRIPTION = 'Reads the elements named by the keys of the latest lines (such as n1 or r2), with their property values as the source holds them, masked as asked. Use it for the elements of the lines when a line does not show what you need. Only the keys of the latest result are read.';
/** The label of a starter tool in its read line and step line. */
export const STARTER_LABELS: Readonly<Record<string, string>> = { [KEYED_ELEMENTS_TOOL]: 'elements by key' };

/** The arguments of the tool for the keys the model named: the entities and the relationships of the latest lines. A key that names no line is left out, and a call that names none reaches the dispatch with no reference, which refuses it as it refuses any call. */
export function elementsOfKeys(keys: unknown, held: AssembledText['keys']): Record<string, unknown> {
  const entities: unknown[] = [];
  const relationships: unknown[] = [];
  for (const key of Array.isArray(keys) ? keys : []) {
    const found = typeof key === 'string' ? held.get(key) : undefined;
    if (found === undefined) continue;
    const { ref } = found;
    if ('entityType' in ref) entities.push(ref);
    else if ('stableId' in ref) relationships.push({ form: 'stored', ...ref });
    else if ('aggregate' in ref) relationships.push({ form: 'aggregate', sourceId: ref.sourceId, ...ref.aggregate });
  }
  return { ...(entities.length === 0 ? {} : { entities }), ...(relationships.length === 0 ? {} : { relationships }) };
}
