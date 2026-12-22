import { agentPlanQuerySchema, agentPlanResponseSchema, type AgentPlanResponse, type ExtensionRoute } from '@neburyx/contracts';
import type { PlanDescriptor, RunLimits } from './model.js';

export interface AgentPlanRouteOptions {
  /** The descriptor a start hands its run, before the count of the patterns a start adds. */
  readonly descriptor: PlanDescriptor;
  readonly limits: RunLimits;
}

/** `GET /v1/agent/plan`: the plan's version, its steps in order with the one that produces the leads, and the run limits as the lifecycle holds them. Mounted only where the agent is available; reads no source. */
export function createAgentPlanRoute(options: AgentPlanRouteOptions): ExtensionRoute {
  const answer: AgentPlanResponse = agentPlanResponseSchema.parse({
    version: options.descriptor.version,
    steps: options.descriptor.steps.map((step) => ({ key: step.key, producesLeads: step.producesLeads })),
    limits: { reads: options.limits.reads, timeMs: options.limits.timeMs, steps: options.limits.steps, rows: options.limits.rows, references: options.limits.references },
  });
  return {
    method: 'GET',
    url: '/v1/agent/plan',
    permission: 'principal',
    capability: 'ai',
    query: agentPlanQuerySchema,
    responseSchema: agentPlanResponseSchema,
    handler: async () => answer,
  };
}
