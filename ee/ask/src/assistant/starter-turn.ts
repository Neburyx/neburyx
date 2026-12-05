import { createHostDispatch, type AgentTool, type CeilingLimits, type HostCeilings, type HostTool } from '@neburyx/ee-assistant-agent';
import type { AuditSink } from '@neburyx/contracts';
import type { GateOperation } from '@neburyx/ee-ai-runtime';
import type { StepScope } from './tool-step.js';

/** What a caller gives the turn to offer starter tools: the tools for the turn's source and mapping, the gate operations they read through, and the ceilings the server allows beyond the turn's own steps and rows. */
export interface StarterOffer {
  readonly tools: (scope: StepScope) => readonly HostTool[];
  readonly operations: (scope: StepScope) => readonly GateOperation[];
  readonly ceilings: (sourceId: string) => HostCeilings;
  readonly limits: CeilingLimits;
}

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
  const tools = offer.tools(scope);
  if (tools.length === 0) return undefined;
  const ceilings: HostCeilings = { ...offer.ceilings(scope.sourceId), steps: settings.maxSteps, ...(settings.rowsAllowed === undefined ? {} : { rows: settings.rowsAllowed }) };
  const dispatch = createHostDispatch({
    request: parts.request,
    scope: { sourceId: scope.sourceId, ...(scope.investigationId === undefined ? {} : { investigationId: scope.investigationId }), mask: scope.mask },
    durable: parts.durable,
    ceilings,
    limits: offer.limits,
    deadline: parts.deadline,
    operations: offer.operations(scope),
    reserved: parts.reserved,
    ledger: parts.ledger,
    runCeilings: { steps: settings.maxSteps, ...(settings.rowsAllowed === undefined ? {} : { rows: settings.rowsAllowed }) },
    usage: () => ({ ...parts.product(), reads: 0 }),
  });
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
