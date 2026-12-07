import type { AgentRunStatusResponse } from '@neburyx/contracts';

type Status = AgentRunStatusResponse;
type Step = Status['steps'][number];

const COMPLETED: ReadonlySet<Step['state']> = new Set(['done', 'partial']);

export const isCompleted = (step: Step): boolean => COMPLETED.has(step.state);

/** Whether the plan reached its lead step: the step marked as producing the leads completed. */
export const leadStepCompleted = (status: Status): boolean => status.steps.some((step) => step.producesLeads && isCompleted(step));
