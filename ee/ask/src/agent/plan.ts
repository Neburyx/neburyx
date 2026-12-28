import { createHash } from 'node:crypto';
import { AGENT_PLAN_PATTERNS_MAX, AGENT_RUN_MAX_LEADS, AGENT_RUN_SELECTION_MAX, DEFAULT_HEAVY_STEP_PERCENT, MAX_READ_REFS, patternDefinitionSchema, PRESET_TEMPLATES, readViewKeys, type AgentStepOutcomeCode, type AnalysisRoles, type ElementRef, type PackPattern, type RelationshipEnds, type TypeDescriptions } from '@neburyx/contracts';
import { analysisOffer, EXPAND_GATE_READS, PACK_PATTERN_GATE_READS, PACK_PATTERN_MATCH_KEYS } from '@neburyx/ee-assistant-agent';
import type { PlanResult, RunHandle, RunPlan, RunRemaining, StepAnswer, StepRequest, StepTag } from '../agent-run/lifecycle.js';
import type { PlanDescriptor, PlanStep } from '../agent-run/model.js';
import { buildLeads } from './leads.js';

const READ_SELECTION = 'read-selection';
const WIDEN = 'widen';
const RUN_PATTERNS = 'run-patterns';

/** The analysis tools in the order the plan runs them, each under its own step key. */
const ANALYSES = ['find_cycles', 'rank_and_group', 'flow_summary', 'shared_identifiers'] as const;
type AnalysisName = (typeof ANALYSES)[number];
const analysisKeyOf = (name: AnalysisName): string => name.replaceAll('_', '-');

/** The step whose call produces the leads: the ranking's, which is always offered. */
const LEAD_STEP = analysisKeyOf('rank_and_group');

const PLAN_STEPS: readonly PlanStep[] = Object.freeze([READ_SELECTION, WIDEN, RUN_PATTERNS, ...ANALYSES.map(analysisKeyOf)].map((key) => Object.freeze({ key, producesLeads: key === LEAD_STEP })));

/** The analysis tools the plan reserves an entry each for, `rank_and_group` among them and counted once. */
const ANALYSIS_STEPS = 4;

/** The plan's own figures, fixed with its version: none comes from a request. */
export interface PlanConstants {
  /** The most elements the selection read names. */
  readonly selectionMax: number;
  /** The most patterns of the pack the plan considers in a run (P); the rest are noted as over the plan's limit. */
  readonly patternsMax: number;
  /** How many hops the widening reads beyond the selection. */
  readonly widenHops: number;
  /** The page size of one widening read: the most neighbours, and relationships, one page shows. */
  readonly widenPage: number;
  /** The time windows the widening reads again, in days back from the run's day; none, so no read of the plan counts back from today. */
  readonly widenWindowsDays: readonly number[];
  /** The most charged read units the widening spends, so the patterns after it keep the rest of the budget. */
  readonly widenReads: number;
  /** The charged read units the widening and the patterns leave for the phases after them (a quarter of the default budget of 40), or more when the lead call's input needs more. */
  readonly readsReserve: number;
  /** The page of one pattern call: the most matches it shows. */
  readonly patternPage: number;
  /** The most start entities one pattern is run from, so the calls of the pattern step and their outcomes stay bounded for any pack. */
  readonly anchorsPerPattern: number;
  /** The longest cycle the cycle analysis looks for. */
  readonly cycleLength: number;
  /** How many of the most central entities the ranking lists, and the seed of its grouping, so the same input gives the same groups. */
  readonly rankTop: number;
  readonly rankSeed: number;
  /** The flow analysis: its window (every date read, up to the end of the run's day), the fewest relationships that make a fan, and the longest delay between two relationships of a rapid movement, in seconds. */
  readonly flowWindow: 'all-dates';
  readonly flowMinLinks: number;
  readonly flowMaxDelaySeconds: number;
  /** The most leads a run stores and shows, by rank; never above the record's most leads. */
  readonly leadsShown: number;
}

export const PLAN_CONSTANTS: PlanConstants = Object.freeze({ selectionMax: AGENT_RUN_SELECTION_MAX, patternsMax: 8, widenHops: 2, widenPage: 25, widenWindowsDays: Object.freeze([]), widenReads: 12, readsReserve: 10, patternPage: 25, anchorsPerPattern: 3, cycleLength: 4, rankTop: 10, rankSeed: 1, flowWindow: 'all-dates', flowMinLinks: 3, flowMaxDelaySeconds: 86_400, leadsShown: 10 });

/** The version of the function that ranks the leads; it is part of the plan's version. */
export const RANKING_VERSION = 'rank.4';

/**
 * The plan's version: a hash of its ordered steps, its constants and the ranking function's version, in the descriptor's version form. It names no pack: the pack is bound to a run by the mapping version and the pattern list version.
 */
export function planVersionOf(steps: readonly PlanStep[], constants: PlanConstants, rankingVersion: string): string {
  const figures = Object.entries(constants).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, value]) => [name, Array.isArray(value) ? [...(value as readonly number[])] : value]);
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

/** What the widening may read along, from the mapping and the pack, never from code: the neighbour types, the relationship types, those of them that carry a time, and the run's day. */
export interface WidenScope {
  readonly neighbourTypes: readonly string[];
  readonly relationshipTypes: readonly string[];
  readonly timedRelationshipTypes: readonly string[];
  /** The entity types each of those relationship types joins, from the mapping: a call reads only along the types that join its entity to its neighbour type. */
  readonly ends: readonly RelationshipEnds[];
  /** Every relationship type the mapping lists with the entity types it joins, read or not: the widening says it widened to none only when it read along all of an entity's. */
  readonly mappedEnds: readonly RelationshipEnds[];
  /** The run's day (`YYYY-MM-DD`), from which the time windows reach back. */
  readonly today: string;
}

/**
 * The widening's names: the relationship types the mapping gives a role (a value relationship, a leg of an intermediary) and those the pack's patterns walk or bind, and the entity types that carry a role or that a pattern starts from, reaches
 * or binds, and the entity types those relationship types join, so each is read; each only where the source's mapping lists it. When neither names a relationship type, which is a plain mapping with a pack of no pattern, they are every relationship type the mapping lists and the entity types it joins, timed where the
 * mapping gives an observed time. A relationship carries a time when the mapping gives it one (its time-window configuration); the gate reads the window on the mapping's own time property.
 */
export function widenScopeOf(roles: AnalysisRoles | undefined, descriptions: TypeDescriptions | undefined, ends: readonly RelationshipEnds[] | undefined, patterns: readonly PlanPattern[], today: string): WidenScope {
  const entityTypes = new Set(descriptions?.entityTypes.map((type) => type.type) ?? []);
  const relationshipTypes = new Set(descriptions?.relationshipTypes.map((type) => type.type) ?? []);
  const named = patterns.flatMap((pattern) => (pattern.form.kind === 'definition' ? [pattern.anchorType, ...pattern.form.definition.steps.flatMap((step) => [step.arrivesAt, ...step.relationshipTypes])] : [pattern.anchorType, ...Object.values(pattern.form.parameters)]));
  const roleRelationships = [...(roles?.relationships.map((relationship) => relationship.type) ?? []), ...(roles?.intermediaries.flatMap((intermediary) => [intermediary.firstLeg, intermediary.secondLeg]) ?? [])];
  const roleEntities = [...(roles?.actors ?? []), ...(roles?.identifiers.map((identifier) => identifier.entityType) ?? []), ...(roles?.intermediaries.map((intermediary) => intermediary.entityType) ?? [])];
  const only = (names: readonly string[], listed: ReadonlySet<string>): string[] => [...new Set(names)].filter((name) => listed.has(name)).sort();
  const byRoles = only([...roleRelationships, ...named], relationshipTypes);
  const mappedEnds = (ends ?? []).filter((end) => relationshipTypes.has(end.type)).map((end) => ({ type: end.type, from: end.from, to: end.to }));
  if (byRoles.length === 0) {
    // a mapping with no role and a pack with no pattern that names a relationship type: every relationship type the mapping lists, between the entity types it joins, timed where the mapping gives it an observed time
    const listed = (ends ?? []).filter((end) => relationshipTypes.has(end.type) && entityTypes.has(end.from) && entityTypes.has(end.to));
    const along = only(listed.map((end) => end.type), relationshipTypes);
    const timed = only(listed.filter((end) => end.timed === true).map((end) => end.type), relationshipTypes);
    return { neighbourTypes: only(listed.flatMap((end) => [end.from, end.to]), entityTypes), relationshipTypes: along, timedRelationshipTypes: timed, ends: listed.map((end) => ({ type: end.type, from: end.from, to: end.to })), mappedEnds, today };
  }
  const along = byRoles;
  const timed = only(roles?.relationships.filter((relationship) => relationship.hasTime).map((relationship) => relationship.type) ?? [], relationshipTypes).filter((type) => along.includes(type));
  const alongEnds = (ends ?? []).filter((end) => along.includes(end.type)).map((end) => ({ type: end.type, from: end.from, to: end.to }));
  return { neighbourTypes: only([...roleEntities, ...named, ...alongEnds.flatMap((end) => [end.from, end.to])], entityTypes), relationshipTypes: along, timedRelationshipTypes: timed, ends: alongEnds, mappedEnds, today };
}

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
 * It reads the selection, widens around what that read returned, goes through the pack's patterns in the pack's order up to the plan's limit (noting each one it could not run with its position; a pack with no pattern is noted, not an
 * error), runs the analyses on what the run read, and sets the leads; whether the run found nothing is decided once, with the leads.
 */
export function lookForMePlan(
  selection: PlanSelection,
  patterns: readonly PlanPattern[],
  constants: PlanConstants,
  widen: WidenScope = NO_WIDENING,
  boundOf: (position: number) => PatternBound | undefined = defaultBound(constants),
  heavyStepPercent: number = DEFAULT_HEAVY_STEP_PERCENT,
  countsReturned = false,
): RunPlan {
  const named = selection.entities.length + selection.relationships.length;
  if (named === 0 || named > constants.selectionMax) throw new RangeError(`a selection names from 1 to ${constants.selectionMax} elements`);
  const args = { entities: [...selection.entities], relationships: [...selection.relationships] };
  const considered = consideredPatterns(patterns, constants);
  const list = patterns.slice(0, considered);
  const sourceId = selection.entities[0]?.sourceId ?? selection.relationships[0]?.sourceId ?? '';
  return async (given: RunHandle): Promise<PlanResult> => {
    const { run, citable, measured } = tracking(given);
    const answer = await run.step(READ_SELECTION, { callId: READ_SELECTION, name: 'get_elements', args });
    const hops = new Map<string, number>();
    for (const key of answer.ok ? answer.references : []) hops.set(key, 0);
    // for a person a type is hidden from, the selected entities are those the read returned
    const returned = new Set(entitiesOf(answer.ok ? answer.references : [], sourceId).map((entity) => JSON.stringify(entity)));
    const selected = countsReturned ? selection.entities.filter((entity) => returned.has(JSON.stringify(entity))).length : selection.entities.length;
    // with no pattern to run, the widening may also spend the patterns' share; the run's admission and the reads reserved after it still bind
    const read = await widenFrom(run, answer.ok ? answer.references : [], sourceId, widen, constants, ANALYSIS_STEPS + considered, hops, considered === 0 ? Number.POSITIVE_INFINITY : constants.widenReads, selected);
    if (read === STOPPED) return 'finished';
    if (patterns.length === 0) await run.note(RUN_PATTERNS, { code: 'no-pattern-defined' });
    else if (patterns.length > considered) await run.note(RUN_PATTERNS, { code: 'over-plan-limit', count: { quality: 'exact', value: patterns.length - considered } });
    await runPatterns(run, list, read, constants, boundOf, heavyStepPercent);
    if (run.signal.aborted) return 'finished';
    const ranked = (await analyse(run, constants, widen.today)).get('rank_and_group');
    return leadsOf(run, ranked, measured, citable, constants, hops);
  };
}

/** What one call of a pattern may charge, as its registered tool declares it: its most gate reads and the most keys one page can add. */
export interface PatternBound {
  readonly reads: number;
  readonly keysPerPage: number;
}

/** The reads a call leaves for the phases after it: the plan's reserve, or the chunks the lead call reads when the run holds what the call can add, whichever is more. */
const readsAfter = (left: RunRemaining, adding: number, constants: PlanConstants): number => Math.max(constants.readsReserve, Math.ceil((left.held + adding) / MAX_READ_REFS));

/** The bound of every pack pattern the plan runs: a run of the gate's pattern path, one page of the plan's size. */
const defaultBound = (constants: PlanConstants) => (): PatternBound => ({ reads: PACK_PATTERN_GATE_READS, keysPerPage: 1 + constants.patternPage * PACK_PATTERN_MATCH_KEYS });

/**
 * The pattern step: each pattern of the pack in the pack's order, run from each entity of its start type the run has read (the selection's, then the widening's, up to the plan's limit), one call each. A pattern that names no start, a
 * form the gate cannot take, one whose cost no bound states and one with no start in what was read are noted with their position and never run; a call the run's allowance cannot admit is noted once and the pattern's other starts are
 * not tried. A call the dispatch refused is in its entry; the plan goes on to the next. A run that ended or waits takes no further call.
 */
async function runPatterns(run: RunHandle, list: readonly PlanPattern[], read: readonly ElementRef[], constants: PlanConstants, boundOf: (position: number) => PatternBound | undefined, heavyStepPercent: number): Promise<void> {
  for (const [position, pattern] of list.entries()) {
    if (run.signal.aborted) return;
    if (pattern.anchorType.length === 0) {
      await run.note(RUN_PATTERNS, { code: 'no-anchor-parameter', position });
      continue;
    }
    if (!validForm(pattern)) {
      await run.note(RUN_PATTERNS, { code: 'invalid-definition', position });
      continue;
    }
    const bound = boundOf(position);
    if (bound === undefined) {
      await run.note(RUN_PATTERNS, { code: 'cost-unknown', position });
      continue;
    }
    const starts = read.filter((entity) => entity.entityType === pattern.anchorType).slice(0, constants.anchorsPerPattern);
    if (starts.length === 0) {
      await run.note(RUN_PATTERNS, { code: 'no-anchor-in-read', position });
      continue;
    }
    const fits = (left: RunRemaining): boolean => left.reads >= bound.reads + readsAfter(left, bound.keysPerPage, constants) && left.entries >= 1 + ANALYSIS_STEPS && left.references >= bound.keysPerPage;
    for (const [index, start] of starts.entries()) {
      if (run.signal.aborted) return;
      if (!fits(run.remaining())) {
        await run.note(RUN_PATTERNS, { code: 'over-allowance', position, count: { quality: 'exact', value: starts.length - index } });
        break;
      }
      const called = await callPattern(run, { callId: `pattern-${position}-${index}`, name: packPatternToolName(position), args: { entity: { entityType: start.entityType, stableId: start.stableId } } }, { position }, bound, heavyStepPercent, fits);
      // a wait that ended without a call is noted; the pattern's other starts would ask again, so the plan goes on to the next pattern
      if (called === 'not-run') break;
      if (!called.ok && (called.code === 'run-stopped' || called.code === 'run-waiting')) return;
      const code = called.ok ? OUTCOME_OF_ANSWER[called.outcome] : undefined;
      if (code !== undefined) {
        await run.note(RUN_PATTERNS, { code, position });
        break;
      }
    }
  }
}

/** Whether a call's declared reads are more than the heavy share of the reads the run has left: whole numbers, strictly more. */
export const isHeavy = (reads: number, left: number, heavyStepPercent: number): boolean => reads * 100 > heavyStepPercent * left;

/**
 * The plan's one call of a pattern. A call whose declared reads are more than the heavy share of what the run has left is not made: it waits for the investigator first (a pre-call wait). A call the operation answers heavy after its probe
 * waits with the probe's continuation held (a post-probe wait). A confirm runs the call once if it still fits; a decline, an expiry or a confirm that no longer fits is noted with the pattern's position and answers `not-run`, never a result.
 */
async function callPattern(run: RunHandle, call: StepRequest, tag: StepTag, bound: PatternBound, heavyStepPercent: number, fits: (left: RunRemaining) => boolean): Promise<StepAnswer | 'not-run'> {
  const description = { reads: call.name, maxReads: bound.reads };
  let answer: StepAnswer;
  if (isHeavy(bound.reads, run.remaining().reads, heavyStepPercent)) {
    const waited = await run.wait(RUN_PATTERNS, { call, tag, fits, description });
    if (!waited.ok) return { ok: false, code: 'run-stopped' };
    if (waited.decision !== 'confirm') {
      await run.note(RUN_PATTERNS, { code: waited.decision, position: tag.position });
      return 'not-run';
    }
    answer = waited.answer;
  } else {
    answer = await run.step(RUN_PATTERNS, call, tag);
  }
  while (answer.ok && answer.outcome === 'waited') {
    const waited = await run.wait(RUN_PATTERNS, { tag, fits, description });
    if (!waited.ok && waited.code === 'run-stopped') return { ok: false, code: 'run-stopped' };
    if (!waited.ok) {
      await run.note(RUN_PATTERNS, { code: 'wait-not-held', position: tag.position });
      return 'not-run';
    }
    if (waited.decision !== 'confirm') {
      await run.note(RUN_PATTERNS, { code: waited.decision, position: tag.position });
      return 'not-run';
    }
    answer = waited.answer;
  }
  return answer;
}

/**
 * The checks of the plan a run of a person with these roles and this widening scope would not make from this selection: each is noted `not-mapped` there. With no entity of the selection known, only a scope with nothing to go along
 * rules the widening out.
 */
export function unmappedChecksOf(roles: AnalysisRoles | undefined, widen: WidenScope, selection: readonly string[], sourceId: string): ReadonlySet<string> {
  const offer = analysisOffer(roles);
  const from = new Set(entitiesOf(selection, sourceId).map((entity) => entity.entityType));
  const widens = from.size === 0 ? widen.neighbourTypes.length > 0 : widen.ends.some((end) => (from.has(end.from) && widen.neighbourTypes.includes(end.to)) || (from.has(end.to) && widen.neighbourTypes.includes(end.from)));
  return new Set([...(widens ? [] : [WIDEN]), ...ANALYSES.filter((name) => !offer[name]).map(analysisKeyOf)]);
}

/** The constant arguments of each analysis: the plan's own, never the model's or the request's. */
function analysisArgs(name: AnalysisName, constants: PlanConstants, today: string): Readonly<Record<string, unknown>> {
  switch (name) {
    case 'find_cycles':
      return { maxLength: constants.cycleLength, increasingTime: false };
    case 'rank_and_group':
      return { measure: 'degree', top: constants.rankTop, seed: constants.rankSeed };
    case 'flow_summary':
      // every date read up to the last instant of the run's day (the end is inclusive): no start, so the window never ends before data whatever its age
      return { windowEnd: `${today}T23:59:59.999999999Z`, minLinks: constants.flowMinLinks, maxDelaySeconds: constants.flowMaxDelaySeconds };
    case 'shared_identifiers':
      return {};
  }
}

/** The outcomes of an answer whose result the plan does not use: refused by the analysis or by the dispatch. */
const NOT_USED: ReadonlySet<string> = new Set(['refused', 'denied', 'not-offered', 'over-ceiling', 'invalid-arguments']);

/**
 * The analysis step: each analysis tool in the plan's order, under its own step key, with the plan's constant arguments, on what the run has read (the dispatch reads the input from the run's checked record). A tool the source's roles do
 * not allow is not installed on the run's dispatch: it is noted `not-mapped` and never called. A call is admitted only while the run has left a read for each chunk of the input, an entry and the keys the input can add; otherwise it is
 * noted `over-allowance`; before the lead call has run, another analysis is admitted only if the lead call's reads and entry are still left after it. A result refused by the analysis or the dispatch is noted `result-not-used`; a failed one is the step's own state. A run that ended or waits takes no further call. The findings of the answers are returned for the
 * leads, in the plan's order.
 */
async function analyse(run: RunHandle, constants: PlanConstants, today: string): Promise<ReadonlyMap<AnalysisName, StepAnswer>> {
  const answers = new Map<AnalysisName, StepAnswer>();
  for (const name of ANALYSES) {
    if (run.signal.aborted) return answers;
    const key = analysisKeyOf(name);
    const left = run.remaining();
    if (!left.analyses.includes(name)) {
      await run.note(key, { code: 'not-mapped' });
      continue;
    }
    const chunks = Math.max(1, Math.ceil(left.held / MAX_READ_REFS));
    const leadPending = name !== 'rank_and_group' && !answers.has('rank_and_group') && left.analyses.includes('rank_and_group');
    if (left.reads < chunks * (leadPending ? 2 : 1) || left.entries < (leadPending ? 2 : 1) || left.references < left.held) {
      await run.note(key, { code: 'over-allowance' });
      continue;
    }
    const answer = await run.step(key, { callId: key, name, args: analysisArgs(name, constants, today) });
    if (!answer.ok) {
      if (answer.code === 'run-stopped' || answer.code === 'run-waiting') return answers;
      continue;
    }
    if (NOT_USED.has(answer.outcome)) await run.note(key, { code: 'result-not-used' });
    answers.set(name, answer);
  }
  return answers;
}

/** The pattern and analysis answers of a run, in order: the findings counts the run measured. */
type Measured = readonly Extract<StepAnswer, { ok: true }>[];

/** The handle the plan uses: the run's own, keeping the keys every step returned (the only keys a lead may cite) and the answers of the pattern and analysis steps. */
function tracking(run: RunHandle): { readonly run: RunHandle; readonly citable: ReadonlySet<string>; readonly measured: Measured } {
  const citable = new Set<string>();
  const measured: Extract<StepAnswer, { ok: true }>[] = [];
  const counted = new Set([RUN_PATTERNS, ...ANALYSES.map(analysisKeyOf)]);
  const keep = (key: string, answer: StepAnswer): void => {
    if (!answer.ok) return;
    for (const reference of answer.references) citable.add(reference);
    if (counted.has(key) && (answer.outcome === 'ok' || answer.outcome === 'partial')) measured.push(answer);
  };
  const tracked: RunHandle = {
    get signal() {
      return run.signal;
    },
    step: async (key, call, tag) => {
      const answer = await run.step(key, call, tag);
      keep(key, answer);
      return answer;
    },
    wait: async (key, pending) => {
      const waited = await run.wait(key, pending);
      if (waited.ok && waited.decision === 'confirm') keep(key, waited.answer);
      return waited;
    },
    note: (key, outcome) => run.note(key, outcome),
    remaining: () => run.remaining(),
    setLeads: (leads) => run.setLeads(leads),
  };
  return { run: tracked, citable, measured };
}

/**
 * The leads and the end of the run, one decision for both: with no ranking call that ended `done` or `partial` no lead can be set and the run is `finished`, its lead step shown as it ended; otherwise the findings of the pattern and
 * analysis steps become leads citing only keys a step returned, those with none are dropped and counted, those past the shown leads are counted, and the rest are set. The run found nothing only when the ranking call ended `done` and every
 * findings count the run measured is an exact zero; a finding with nothing to cite, a partial result, or a not-done code is `finished`, never `found-nothing`.
 */
async function leadsOf(run: RunHandle, ranked: StepAnswer | undefined, measured: Measured, citable: ReadonlySet<string>, constants: PlanConstants, hops: ReadonlyMap<string, number>): Promise<PlanResult> {
  if (ranked === undefined || !ranked.ok || (ranked.outcome !== 'ok' && ranked.outcome !== 'partial') || run.signal.aborted) return 'finished';
  const findings = measured.flatMap((answer) => answer.findings);
  const built = buildLeads(findings, citable, Math.min(constants.leadsShown, AGENT_RUN_MAX_LEADS), hops);
  if (built.dropped > 0) await run.note(LEAD_STEP, { code: 'dropped-no-citable-element', count: { quality: 'exact', value: built.dropped } });
  if (built.notShown > 0) await run.note(LEAD_STEP, { code: 'leads-not-shown', count: { quality: 'exact', value: built.notShown } });
  if (built.leads.length > 0) {
    await run.setLeads(built.leads);
    return 'finished';
  }
  const nothing = ranked.outcome === 'ok' && measured.every((answer) => answer.outcome === 'ok' && answer.findings.length === 0);
  return nothing ? 'found-nothing' : 'finished';
}

/** The widening's answer when the run ended or waits: nothing after it runs. */
const STOPPED = Symbol('stopped');

const NO_WIDENING: WidenScope = Object.freeze({ neighbourTypes: [], relationshipTypes: [], timedRelationshipTypes: [], ends: [], mappedEnds: [], today: '1970-01-01' });

const DAY_MS = 86_400_000;
const instantOf = (day: string, back: number): string => new Date(Date.parse(`${day}T00:00:00Z`) - back * DAY_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** The entities among the keys of a step's references, as an expansion names its start; a key of another source or no entity is left out. */
function entitiesOf(keys: readonly string[], sourceId: string): ElementRef[] {
  return keys.flatMap((key) => {
    const read = readViewKeys([key], sourceId);
    return read.ok ? read.refs.entities.map((ref) => ({ sourceId: ref.sourceId, entityType: ref.entityType, stableId: ref.stableId })) : [];
  });
}

/**
 * The widening: from the entities the gate returned to the selection read, one hop at a time up to the plan's hops, one `expand` per neighbour type along the relationship types that join the entity to it for every entity of the hop, then
 * again in each time window over those that carry a time; a neighbour type no listed relationship type joins is not read. Each call
 * is admitted only while the widening's own reads stay within its `share` (the plan's share, or with no pattern to run the patterns' share too), the run has left its declared reads plus the reads reserved for the phases after it, one entry plus the entries reserved for them (one start for each
 * pattern and each analysis), and the keys one page can add; when one is short the widening stops and says so, and when it makes no call at all it says why. Each key a call returns is noted in `hops` with the hop it was first reached at, for the ranking.
 */
async function widenFrom(run: RunHandle, selected: readonly string[], sourceId: string, scope: WidenScope, constants: PlanConstants, reservedEntries: number, hops: Map<string, number>, share: number, selectedEntities: number): Promise<readonly ElementRef[] | typeof STOPPED> {
  const read = entitiesOf(selected, sourceId).filter((entity, index, all) => all.findIndex((other) => JSON.stringify(other) === JSON.stringify(entity)) === index);
  if (scope.neighbourTypes.length === 0) return noteNotWidened(run, read, 'nothing-to-widen-along');
  if (read.length === 0) return noteNotWidened(run, read, 'no-entity-to-widen-from');
  const windows = scope.timedRelationshipTypes.length === 0 ? [] : constants.widenWindowsDays;
  const keysPerCall = 1 + 2 * constants.widenPage;
  const admitted = (): boolean => {
    const left = run.remaining();
    return (calls + 1) * EXPAND_GATE_READS <= share && left.reads >= EXPAND_GATE_READS + readsAfter(left, keysPerCall, constants) && left.entries >= 1 + reservedEntries && left.references >= keysPerCall;
  };
  // the relationship types of a list that join an entity type to a neighbour type, either way round; none means there is nothing to read between them and no call is made
  const joining = (types: readonly string[], entityType: string, neighbourType: string): string[] =>
    types.filter((type) => scope.ends.some((end) => end.type === type && ((end.from === entityType && end.to === neighbourType) || (end.from === neighbourType && end.to === entityType))));
  const seen = new Set<string>();
  let frontier = [...read];
  for (const anchor of frontier) seen.add(JSON.stringify(anchor));
  let calls = 0;
  // whether every call so far answered in full that its entity has no relationship of the types read: no key but its own, an ok outcome, every count exact
  let none = true;
  // whether a call was refused or read only part of what it asked for, so the widening is a lower bound even when it ran to the end
  let cut = false;
  // the entities and neighbour types whose read over all the relationship types counted none exactly: a window over some of those types holds no more, so it is not read again
  const empty = new Set<string>();
  for (let hop = 0; hop < constants.widenHops && frontier.length > 0; hop += 1) {
    const next: ElementRef[] = [];
    // the neighbour types the hop's own entities are of come first, so each entity reads along what joins it to the others before any other kind of neighbour
    const own = new Set(frontier.map((anchor) => anchor.entityType));
    const ordered = [...scope.neighbourTypes.filter((type) => own.has(type)), ...scope.neighbourTypes.filter((type) => !own.has(type))];
    // every entity of the hop over all its relationship types first, then each time window again; within each, round by round over the entities, one neighbour type each a round, so a short budget reaches every entity before it reads one again
    for (const window of [undefined, ...windows]) {
      const perAnchor = frontier.map((anchor) => ordered.flatMap((neighbourType) => {
        const along = joining(window === undefined ? scope.relationshipTypes : scope.timedRelationshipTypes, anchor.entityType, neighbourType);
        return along.length === 0 ? [] : [{ anchor, neighbourType, along }];
      }));
      const rounds = Math.max(0, ...perAnchor.map((list) => list.length));
      const planned = Array.from({ length: rounds }, (_, round) => perAnchor.flatMap((list) => list.slice(round, round + 1))).flat();
      for (const { anchor, neighbourType, along } of planned) {
        if (run.signal.aborted) return STOPPED;
        const pair = JSON.stringify([anchor, neighbourType]);
        if (window !== undefined && empty.has(pair)) continue;
        if (!admitted()) {
          await run.note(WIDEN, { code: 'widening-stopped-at-budget', count: { quality: 'exact', value: calls } });
          return read;
        }
        const args = {
          // the tool names an entity by its type and ID; the source is the run's own
          entity: { entityType: anchor.entityType, stableId: anchor.stableId },
          neighbourTypes: [neighbourType],
          direction: 'any',
          relationshipTypes: along,
          ...(window === undefined ? {} : { from: instantOf(scope.today, window), to: instantOf(scope.today, 0) }),
        };
        const answer = await run.step(WIDEN, { callId: `widen-${calls}`, name: 'expand', args });
        calls += 1;
        // a run that ended or waits takes no further read; any other refusal leaves the next call to its own admission
        if (!answer.ok && (answer.code === 'run-stopped' || answer.code === 'run-waiting')) return STOPPED;
        if (!answer.ok) {
          none = false;
          cut = true;
          continue;
        }
        // an expansion that read only part of its entity's neighbours leaves the analyses a lower bound
        if (answer.outcome !== 'ok') cut = true;
        const counted = answer.outcome === 'ok' && answer.coverage !== undefined && answer.coverage.every((quality) => quality === 'exact') && answer.references.every((key) => isEntityKey(key, anchor, sourceId));
        if (!counted) none = false;
        else if (window === undefined) empty.add(pair);
        for (const key of answer.references) if (!hops.has(key)) hops.set(key, hop + 1);
        for (const entity of entitiesOf(answer.references, sourceId)) {
          const key = JSON.stringify(entity);
          if (!seen.has(key)) {
            seen.add(key);
            next.push(entity);
            read.push(entity);
          }
        }
      }
    }
    frontier = next;
  }
  // every neighbour type was one no listed relationship type joins to an entity read
  if (calls === 0) return noteNotWidened(run, read, 'nothing-to-widen-along');
  if (cut) await run.note(WIDEN, { code: 'widening-cut' });
  // it ran to the end, the selection read returned every selected entity, it read along every relationship type the mapping lists for their types, and each call counted none exactly: the entities have no relationship, which the analyses may say exactly
  const types = new Set(read.map((entity) => entity.entityType));
  const everyType = scope.mappedEnds.filter((end) => types.has(end.from) || types.has(end.to)).every((end) => scope.relationshipTypes.includes(end.type));
  if (none && read.length === selectedEntities && everyType) await run.note(WIDEN, { code: 'widened-to-none' });
  return read;
}

/** Whether a key is the key of one entity, the given one: an expansion cites its own entity. */
function isEntityKey(key: string, entity: ElementRef, sourceId: string): boolean {
  const [only, ...more] = entitiesOf([key], sourceId);
  return more.length === 0 && only !== undefined && only.entityType === entity.entityType && only.stableId === entity.stableId;
}

/** A widening that makes no call says why on its step: the mapping and the pack name nothing to widen along from the entities read, or the selection read returned no entity to widen from. */
async function noteNotWidened(run: RunHandle, read: ElementRef[], code: 'nothing-to-widen-along' | 'no-entity-to-widen-from'): Promise<ElementRef[]> {
  await run.note(WIDEN, { code });
  return read;
}
