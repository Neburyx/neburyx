import { AGENT_RUN_SELECTION_MAX, readViewKeys, type ElementRef } from '@neburyx/contracts';
import type { PlanResult, RunHandle, RunPlan } from '../agent-run/lifecycle.js';
import type { PlanDescriptor } from '../agent-run/model.js';

const READ_SELECTION = 'read-selection';

/** The fixed plan's descriptor: its version and its step keys in order. It grows with the steps of the plan; the step that produces the leads is marked when the plan has one. */
export const AGENT_PLAN_DESCRIPTOR: PlanDescriptor = Object.freeze({ version: 'look-for-me.1', steps: Object.freeze([Object.freeze({ key: READ_SELECTION, producesLeads: false })]) });

/** The plan's own figures, fixed with its version: none comes from a request. */
export interface PlanConstants {
  /** The most elements the selection read names. */
  readonly selectionMax: number;
}

export const PLAN_CONSTANTS: PlanConstants = Object.freeze({ selectionMax: AGENT_RUN_SELECTION_MAX });

/** A relationship of the selection as the read of elements names it: a stored one by its identity, an aggregated one by its type and ends. */
type SelectedRelationship =
  | { readonly form: 'stored'; readonly sourceId: string; readonly type: string; readonly from: string; readonly to: string; readonly stableId: string }
  | { readonly form: 'aggregate'; readonly sourceId: string; readonly type: string; readonly from: ElementRef; readonly to: ElementRef };

/** The elements a person selected, as references of the investigation's source; read from the view's keys, never from a value. */
export interface PlanSelection {
  readonly entities: readonly ElementRef[];
  readonly relationships: readonly SelectedRelationship[];
}

/** A pattern the pack defines for the source, by its identity. */
export interface PlanPattern {
  readonly id: string;
}

/** The selection the keys of a view name on a source, or undefined when a key is not one the plan can read (another source, a repeat, a derived relationship or no element at all). */
export function selectionOf(keys: readonly string[], sourceId: string): PlanSelection | undefined {
  const read = readViewKeys(keys, sourceId);
  if (!read.ok || read.refs.derived.length > 0) return undefined;
  const { entities, edges, aggregates } = read.refs;
  return {
    entities: entities.map((ref) => ({ sourceId: ref.sourceId, entityType: ref.entityType, stableId: ref.stableId })),
    relationships: [
      ...edges.map((ref) => ({ form: 'stored' as const, sourceId: ref.sourceId, type: ref.type, from: ref.from, to: ref.to, stableId: ref.stableId })),
      ...aggregates.map((ref) => ({ form: 'aggregate' as const, sourceId: ref.sourceId, type: ref.aggregate.type, from: ref.aggregate.from, to: ref.aggregate.to })),
    ],
  };
}

/**
 * The fixed plan for one start: the selection, the pack's patterns and the plan's constants are bound here, and the plan it returns takes the run's handle and nothing else, so every read it makes is a step of the run through the run's dispatch.
 * Its first step reads the selection; the run has found something when that read returned what was asked, in whole or in part. The patterns are not read by this version of the plan.
 */
export function lookForMePlan(selection: PlanSelection, patterns: readonly PlanPattern[], constants: PlanConstants): RunPlan {
  const named = selection.entities.length + selection.relationships.length;
  if (named === 0 || named > constants.selectionMax) throw new RangeError(`a selection names from 1 to ${constants.selectionMax} elements`);
  const args = { entities: [...selection.entities], relationships: [...selection.relationships] };
  return async (run: RunHandle): Promise<PlanResult> => {
    const answer = await run.step(READ_SELECTION, { callId: READ_SELECTION, name: 'get_elements', args });
    return answer.ok && (answer.outcome === 'ok' || answer.outcome === 'partial') ? 'finished' : 'found-nothing';
  };
}
