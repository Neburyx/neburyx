import { createHash } from 'node:crypto';
import { AGENT_PLAN_PATTERNS_MAX, AGENT_RUN_SELECTION_MAX, patternDefinitionSchema, PRESET_TEMPLATES, readViewKeys, type AgentStepOutcomeCode, type ElementRef, type PackPattern } from '@neburyx/contracts';
import type { PlanResult, RunHandle, RunPlan } from '../agent-run/lifecycle.js';
import type { PlanDescriptor, PlanStep } from '../agent-run/model.js';

const READ_SELECTION = 'read-selection';
const RUN_PATTERNS = 'run-patterns';

/** The plan's steps in order. The step that produces the leads is marked when the plan has one. */
const PLAN_STEPS: readonly PlanStep[] = Object.freeze([Object.freeze({ key: READ_SELECTION, producesLeads: false }), Object.freeze({ key: RUN_PATTERNS, producesLeads: false })]);

/** The plan's own figures, fixed with its version: none comes from a request. */
export interface PlanConstants {
  /** The most elements the selection read names. */
  readonly selectionMax: number;
  /** The most patterns of the pack the plan considers in a run (P); the rest are noted as over the plan's limit. */
  readonly patternsMax: number;
}

export const PLAN_CONSTANTS: PlanConstants = Object.freeze({ selectionMax: AGENT_RUN_SELECTION_MAX, patternsMax: 8 });

/** The version of the function that ranks the leads; it is part of the plan's version. */
export const RANKING_VERSION = 'rank.1';

/**
 * The plan's version: a hash of its ordered steps, its constants and the ranking function's version, in the descriptor's version form. It names no pack: the pack is bound to a run by the mapping version and the pattern list version.
 */
export function planVersionOf(steps: readonly PlanStep[], constants: PlanConstants, rankingVersion: string): string {
  const figures = Object.entries(constants).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const hash = createHash('sha256')
    .update(JSON.stringify({ steps: steps.map((step) => [step.key, step.producesLeads]), constants: figures, ranking: rankingVersion }))
    .digest('hex');
  return `look-for-me:${hash.slice(0, 24)}`;
}

/** The fixed plan's descriptor: its version and its step keys in order. A run's descriptor adds the number of patterns it considers. */
export const AGENT_PLAN_DESCRIPTOR: PlanDescriptor = Object.freeze({ version: planVersionOf(PLAN_STEPS, PLAN_CONSTANTS, RANKING_VERSION), steps: PLAN_STEPS });

/** The name a pattern's tool has on a run's dispatch: by its position in the pack's list, so no word of the pack is in a tool name. */
export const packPatternToolName = (position: number): string => `pack_pattern_${position}`;

/** A relationship of the selection as the read of elements names it: a stored one by its identity, an aggregated one by its type and ends. */
type SelectedRelationship =
  | { readonly form: 'stored'; readonly sourceId: string; readonly type: string; readonly from: string; readonly to: string; readonly stableId: string }
  | { readonly form: 'aggregate'; readonly sourceId: string; readonly type: string; readonly from: ElementRef; readonly to: ElementRef };

/** The elements a person selected, as references of the investigation's source; read from the view's keys, never from a value. */
export interface PlanSelection {
  readonly entities: readonly ElementRef[];
  readonly relationships: readonly SelectedRelationship[];
}

/** A pattern of the pack, as the plan reads it from the list bound at the start. */
export type PlanPattern = PackPattern;

/** How many of the pack's patterns a run considers: never more than the plan's limit, nor than the contract's. */
export const consideredPatterns = (patterns: readonly PlanPattern[], constants: PlanConstants): number => Math.min(patterns.length, constants.patternsMax, AGENT_PLAN_PATTERNS_MAX);

/** Whether a pattern's form is one the gate's pattern path can take: a definition its schema accepts, or a preset of a known template that names where it starts. Nothing is clamped or guessed. */
function validForm(pattern: PlanPattern): boolean {
  if (pattern.anchorType.length === 0) return false;
  if (pattern.form.kind === 'definition') return patternDefinitionSchema.safeParse(pattern.form.definition).success && pattern.form.definition.anchorType === pattern.anchorType;
  const { template, parameters } = pattern.form;
  return PRESET_TEMPLATES.some((known) => known === template) && Object.values(parameters).every((value) => typeof value === 'string' && value.length > 0);
}

/** The outcome a pattern call's answer gives beside its `pattern-called` link: a tool the run does not offer, or a definition the gate's compile refused. */
const OUTCOME_OF_ANSWER: Readonly<Record<string, AgentStepOutcomeCode>> = { 'not-offered': 'not-offered', 'invalid-arguments': 'invalid-definition' };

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
 * Its first step reads the selection; the run has found something when that read returned what was asked, in whole or in part. Its second step goes through the pack's patterns in the pack's order, up to the plan's limit, and notes each one it
 * could not run with its position; a pack with no pattern is noted, not an error, and the plan goes on.
 */
export function lookForMePlan(selection: PlanSelection, patterns: readonly PlanPattern[], constants: PlanConstants): RunPlan {
  const named = selection.entities.length + selection.relationships.length;
  if (named === 0 || named > constants.selectionMax) throw new RangeError(`a selection names from 1 to ${constants.selectionMax} elements`);
  const args = { entities: [...selection.entities], relationships: [...selection.relationships] };
  const considered = consideredPatterns(patterns, constants);
  const list = patterns.slice(0, considered);
  return async (run: RunHandle): Promise<PlanResult> => {
    const answer = await run.step(READ_SELECTION, { callId: READ_SELECTION, name: 'get_elements', args });
    const found = answer.ok && (answer.outcome === 'ok' || answer.outcome === 'partial');
    if (patterns.length === 0) await run.note(RUN_PATTERNS, { code: 'no-pattern-defined' });
    else if (patterns.length > considered) await run.note(RUN_PATTERNS, { code: 'over-plan-limit', count: { quality: 'exact', value: patterns.length - considered } });
    for (const [position, pattern] of list.entries()) {
      if (run.signal.aborted) break;
      if (!validForm(pattern)) {
        await run.note(RUN_PATTERNS, { code: 'invalid-definition', position });
        continue;
      }
      const called = await run.step(RUN_PATTERNS, { callId: `pattern-${position}`, name: packPatternToolName(position), args: {} }, { position });
      const code = called.ok ? OUTCOME_OF_ANSWER[called.outcome] : undefined;
      if (code !== undefined) await run.note(RUN_PATTERNS, { code, position });
    }
    return found ? 'finished' : 'found-nothing';
  };
}
