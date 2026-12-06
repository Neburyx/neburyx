import type { PlanDescriptor } from '../agent-run/model.js';

/** The fixed plan's descriptor: its version and its step keys in order. It grows with the steps of the plan; the step that produces the leads is marked when the plan has one. */
export const AGENT_PLAN_DESCRIPTOR: PlanDescriptor = Object.freeze({ version: 'look-for-me.1', steps: Object.freeze([Object.freeze({ key: 'read-selection', producesLeads: false })]) });
