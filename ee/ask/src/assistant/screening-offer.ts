import type { AuditSink } from '@neburyx/contracts';
import { createHostDispatch, type AgentTool, type HostCeilings, type createStepLedger } from '@neburyx/ee-assistant-agent';
import { CEILING_LIMITS } from './host-ceilings.js';
import { SCREEN_LIST_TOOL, screenListTool, type ScreenListOptions } from './screen-list.js';
import type { ScreeningStore } from './screening-store.js';
import { checkToolPolicy, policyToolOf } from './tool-policy.js';
import type { StepScope } from './tool-step.js';

/** What a turn needs to offer screening: where finished screenings are kept, and the ceilings and bounds of one source. */
export interface ScreeningTurnOptions {
  readonly store: () => ScreeningStore;
  /** The host's per-turn ceilings and the bounds of one screening for a source, from the assistant's settings; undefined when screening is not configured for it. */
  readonly settings: (sourceId: string, page?: number) => { readonly ceilings: HostCeilings; readonly comparisons: number; readonly matchCap: number } | undefined;
}

export interface ScreeningOffer {
  /** The tool the model is offered: its run goes through the host dispatch, which writes the event of every step. */
  readonly tool: AgentTool;
  /** How many steps of this tool ran so far this turn. */
  readonly steps: () => number;
  /** The ceiling the host dispatch reached, when it did. */
  readonly reached: () => string | undefined;
  /** The IDs of every screening of this turn whose audit event is stored, in order, so that the turn can point to each of them. */
  readonly releasedIds: () => readonly string[];
}

export interface ScreeningOfferInput {
  readonly options: ScreeningTurnOptions | undefined;
  /** The scope of the turn's reads, with the request carrying the turn's own signal. */
  readonly scope: StepScope;
  /** The ledger of step events, which stores each event on the durable writer; absent, no screening is offered. */
  readonly ledger: ReturnType<typeof createStepLedger> | undefined;
  /** The policy version of the person's decision on the source, kept with a finished screening. */
  readonly policyVersion?: string | undefined;
  /** The source's page as it is now, which bounds the rows a screening may take. */
  readonly page?: number | undefined;
  readonly durable: (() => AuditSink | undefined) | undefined;
  /** The turn's own cancel and time. */
  readonly signal: AbortSignal;
  readonly deadline: AbortSignal;
  /** The names the product owns: a tool of the host that takes one of them is not offered. */
  readonly reserved: readonly string[];
  /** The steps the turn has taken, screening's own included. */
  readonly stepsTaken: () => number;
  readonly maxSteps: number;
  /** The elements of the latest result the model read, by the key it was given for each. */
  readonly tokens?: ScreenListOptions['tokens'];
}

/**
 * Offers `screen_list` to the model of a turn only when everything it stands on is there: an investigation, the operator's approved lists, the mapping's screening declaration for the source, the durable writer that stores the
 * audit event of each step, ceilings that pass the policy check, and a name no product tool holds. The tool keeps its result back from the person until the event of its step is stored.
 */
export function screeningOfferOf(input: ScreeningOfferInput): ScreeningOffer | undefined {
  const { options, scope, ledger, durable } = input;
  if (options === undefined || ledger === undefined || durable === undefined || scope.investigationId === undefined) return undefined;
  const { request } = scope;
  const watchlists = request.watchlists;
  const roles = request.screeningRoles?.(scope.sourceId);
  if (watchlists === undefined || roles === undefined || roles.size === 0 || watchlists.lists().length === 0) return undefined;
  const configured = options.settings(scope.sourceId, input.page);
  if (configured === undefined) return undefined;
  const store = options.store();
  const binding = { userId: request.principalId, investigationId: scope.investigationId, sourceId: scope.sourceId, mask: scope.mask, ...(input.policyVersion === undefined ? {} : { policyVersion: input.policyVersion }) };
  const released: string[] = [];
  const tool = screenListTool({
    watchlists,
    roles,
    record: (run) => store.put(binding, run, { pending: true }),
    settle: (id, recorded) => {
      if (recorded) {
        store.release(id);
        released.push(id);
      } else store.drop(id);
    },
    signal: input.signal,
    comparisons: configured.comparisons,
    matchCap: configured.matchCap,
    ...(input.tokens === undefined ? {} : { tokens: input.tokens }),
  });
  if (!checkToolPolicy(policyToolOf(SCREEN_LIST_TOOL, tool), { operations: [], ceilings: configured.ceilings }).ok) return undefined;
  let screeningSteps = 0;
  const host = createHostDispatch({
    request,
    scope: { sourceId: scope.sourceId, investigationId: scope.investigationId, mask: scope.mask },
    durable,
    ceilings: configured.ceilings,
    limits: CEILING_LIMITS,
    deadline: input.deadline,
    reserved: input.reserved,
    ledger,
    runCeilings: { steps: input.maxSteps },
    usage: () => ({ steps: Math.max(0, input.stepsTaken() - screeningSteps), reads: 0, rows: 0 }),
  });
  host.addTool(tool);
  const offer = host.offers().find((candidate) => candidate.name === SCREEN_LIST_TOOL);
  if (offer === undefined) return undefined;
  return {
    tool: {
      name: offer.name,
      description: offer.description,
      schema: offer.schema,
      run: async (_args, toolRequest, control) => {
        const before = host.counts().steps;
        const text = await host.dispatch(toolRequest, control);
        screeningSteps += host.counts().steps - before;
        return text;
      },
    },
    steps: () => screeningSteps,
    reached: () => host.counts().reached,
    releasedIds: () => [...released],
  };
}
