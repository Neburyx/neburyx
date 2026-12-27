import type { AnalysisRoles, PackPattern, TypeDescriptions } from '@neburyx/contracts';
import { EXPAND_GATE_READS } from '@neburyx/ee-assistant-agent';
import { describe, expect, it } from 'vitest';
import type { RunHandle, StepAnswer } from '../agent-run/lifecycle.js';
import { lookForMePlan, PLAN_CONSTANTS, widenScopeOf, type PlanSelection, type WidenScope } from './plan.js';

const SOURCE = 'demo';
const key = (type: string, id: string) => JSON.stringify(['node', SOURCE, type, id]);
const selection: PlanSelection = { entities: [{ sourceId: SOURCE, entityType: 'Alpha', stableId: 'alpha-1' }], relationships: [] };
/** Every relationship type of the tests joins each pair of the entity types, so only what a test changes decides the calls. */
const ENDS = ['LINKS', 'MOVES'].flatMap((type) => ['Alpha', 'Beta', 'Gamma'].flatMap((from) => ['Alpha', 'Beta', 'Gamma'].map((to) => ({ type, from, to }))));
const scope = (over: Partial<WidenScope> = {}): WidenScope => ({ neighbourTypes: ['Beta'], relationshipTypes: ['LINKS'], timedRelationshipTypes: [], ends: ENDS, mappedEnds: ENDS, today: '2026-03-31', ...over });
/** The entries the plan reserves after the widening with no pattern: its analysis steps. */
const RESERVED = 4;

interface Left {
  reads: number;
  entries: number;
  references: number;
}

/**
 * A handle that charges each step as a run would: the selection read one read, each expansion the gate reads of an expansion, one entry each, and the keys each answer returns; `answerOf` gives an expansion's keys or a refusal.
 */
function budgeted(left: Left, answerOf: (call: number, args: Record<string, unknown>) => readonly string[] | StepAnswer = () => []) {
  const calls: Record<string, unknown>[] = [];
  const notes: [string, unknown][] = [];
  const controller = new AbortController();
  const handle: RunHandle = {
    signal: controller.signal,
    wait: async () => ({ ok: false, code: 'invalid-wait' }),
    step: async (stepKey, request) => {
      if (stepKey === 'read-selection') {
        left.reads -= 1;
        left.entries -= 1;
        left.references -= 1;
        return { ok: true, text: '', stepId: 's0', outcome: 'ok', references: [key('Alpha', 'alpha-1')], findings: [] };
      }
      // a pattern's call is answered with nothing and not counted: these tests are of the widening's calls
      if (stepKey !== 'widen') return { ok: true, text: '', stepId: `p-${request.callId}`, outcome: 'ok', references: [], findings: [] };
      calls.push(request.args);
      const answer = answerOf(calls.length - 1, request.args);
      if (!Array.isArray(answer)) return answer as StepAnswer;
      const keys = answer as readonly string[];
      left.reads -= EXPAND_GATE_READS;
      left.entries -= 1;
      left.references -= keys.length;
      return { ok: true, text: '', stepId: `s${calls.length}`, outcome: 'ok', references: keys, findings: [], coverage: ['exact'] };
    },
    note: async (stepKey, outcome) => (notes.push([stepKey, outcome]), { ok: true }),
    setLeads: async () => ({ ok: true }),
    remaining: () => ({ ...left, held: 0, analyses: [] }),
  };
  return { handle, calls, notes, controller };
}

/** A key of a relationship an expansion returned: it says the entity has one, and adds no entity to the next hop. */
const LINK = JSON.stringify(['edge', SOURCE, 'LINKS', 'Alpha', 'Beta', 'l-1']);
/** A pack pattern that starts from the selection's entity type. */
const PATTERN: PackPattern = { id: 'p', label: 'P', anchorType: 'Alpha', form: { kind: 'preset', template: 'shared-attribute', parameters: { anchor: 'Alpha', attribute: 'Beta', via: 'LINKS' } } };
/** The plan's constants with a widening share that does not bind, for the tests of what the widening reads. */
const UNCAPPED = { ...PLAN_CONSTANTS, widenReads: 400 };
// the widening's windowed re-reads, which the plan's own constants no longer make, still work for constants that give windows
const WINDOWED = { ...UNCAPPED, widenWindowsDays: [90, 365] };
const plenty = (): Left => ({ reads: 400, entries: 200, references: 20_000 });
const fit = (calls: number): Left => ({ reads: 1 + calls * EXPAND_GATE_READS + PLAN_CONSTANTS.readsReserve, entries: 1 + calls + RESERVED, references: 1 + calls * (1 + 2 * PLAN_CONSTANTS.widenPage) });

describe('the widening\'s names', () => {
  const descriptions = (entities: readonly string[], relationships: readonly string[]): TypeDescriptions => ({ entityTypes: entities.map((type) => ({ type, label: type, displayName: type })), relationshipTypes: relationships.map((type) => ({ type })) }) as TypeDescriptions;
  const roles = (actors: readonly string[], relationships: readonly { type: string; hasTime: boolean }[]): AnalysisRoles => ({ actors, identifiers: [], relationships: relationships.map((relationship) => ({ ...relationship, valueProperty: 'quantity' })), intermediaries: [] }) as unknown as AnalysisRoles;

  it.each([
    ['one mapping', ['Alpha', 'Beta', 'Gamma'], ['LINKS', 'MOVES']],
    ['another mapping', ['Uno', 'Dos', 'Tres'], ['JOINS', 'SENDS']],
  ])('come from the roles and the patterns of %s, each only where the mapping lists it, and a relationship carries a time only where the mapping gives one', (_name, entities, relationships) => {
    const [first, second, third] = entities as [string, string, string];
    const [plain, timed] = relationships as [string, string];
    const ends = [{ type: plain, from: first, to: third }, { type: timed, from: second, to: second }, { type: 'OTHER', from: first, to: second }];
    const read = widenScopeOf(roles([second, 'Unlisted'], [{ type: timed, hasTime: true }, { type: 'UNLISTED', hasTime: true }]), descriptions(entities, [...relationships, 'OTHER']), ends, [{ id: 'p', label: 'P', anchorType: first, form: { kind: 'definition', definition: { anchorType: first, steps: [{ relationshipTypes: [plain], direction: 'out', arrivesAt: third }] } } }] as never, '2026-03-31');
    expect(read).toEqual({ neighbourTypes: [first, second, third].sort(), relationshipTypes: [plain, timed].sort(), timedRelationshipTypes: [timed], ends: ends.slice(0, 2), mappedEnds: ends, today: '2026-03-31' });
  });

  it.each([
    ['one mapping', ['Alpha', 'Beta', 'Gamma'], ['LINKS', 'MOVES']],
    ['another mapping', ['Uno', 'Dos', 'Tres'], ['JOINS', 'SENDS']],
  ])('are every relationship type %s lists, with the entity types they join, when no role and no pattern names one; a time only where the mapping gives one', (_name, entities, relationships) => {
    const [first, second, third] = entities as [string, string, string];
    const [plain, timed] = relationships as [string, string];
    const ends = [{ type: plain, from: first, to: second }, { type: timed, from: second, to: second, timed: true as const }, { type: 'UNLISTED', from: first, to: third }];
    expect(widenScopeOf(undefined, descriptions(entities, relationships), ends, [], '2026-03-31')).toEqual({ neighbourTypes: [first, second].sort(), relationshipTypes: [plain, timed].sort(), timedRelationshipTypes: [timed], ends: ends.slice(0, 2).map(({ type, from, to }) => ({ type, from, to })), mappedEnds: ends.slice(0, 2).map(({ type, from, to }) => ({ type, from, to })), today: '2026-03-31' });
    expect(widenScopeOf(roles([], []), descriptions(entities, relationships), ends, [], '2026-03-31').relationshipTypes).toEqual([plain, timed].sort());
  });

  it('keep to the roles and the patterns when they name a relationship type, and do not add the others the mapping lists', () => {
    const ends = [{ type: 'LINKS', from: 'Alpha', to: 'Beta' }, { type: 'MOVES', from: 'Alpha', to: 'Gamma', timed: true as const }];
    expect(widenScopeOf(roles(['Beta'], [{ type: 'LINKS', hasTime: false }]), descriptions(['Alpha', 'Beta', 'Gamma'], ['LINKS', 'MOVES']), ends, [], '2026-03-31')).toMatchObject({ neighbourTypes: ['Alpha', 'Beta'], relationshipTypes: ['LINKS'], timedRelationshipTypes: [] });
  });

  it.each([
    ['one mapping', ['Alpha', 'Beta', 'Gamma'], ['LINKS', 'MOVES']],
    ['another mapping', ['Uno', 'Dos', 'Tres'], ['JOINS', 'SENDS']],
  ])('go to the entity types a role relationship of %s joins when no role and no pattern names an entity type', (_name, entities, relationships) => {
    const [first, , third] = entities as [string, string, string];
    const [valued, other] = relationships as [string, string];
    const ends = [{ type: valued, from: first, to: first, timed: true as const }, { type: other, from: first, to: third }];
    expect(widenScopeOf(roles([], [{ type: valued, hasTime: true }]), descriptions(entities, relationships), ends, [], '2026-03-31')).toEqual({ neighbourTypes: [first], relationshipTypes: [valued], timedRelationshipTypes: [valued], ends: [{ type: valued, from: first, to: first }], mappedEnds: ends.map(({ type, from, to }) => ({ type, from, to })), today: '2026-03-31' });
  });

  it('go also to the entity types a role relationship joins when a role names another entity type, and the plan reads that relationship', async () => {
    const ends = [{ type: 'LINKS', from: 'Alpha', to: 'Alpha', timed: true as const }, { type: 'MOVES', from: 'Alpha', to: 'Gamma' }];
    const read = widenScopeOf(roles(['Beta'], [{ type: 'LINKS', hasTime: true }]), descriptions(['Alpha', 'Beta', 'Gamma'], ['LINKS', 'MOVES']), ends, [], '2026-03-31');
    expect(read).toEqual({ neighbourTypes: ['Alpha', 'Beta'], relationshipTypes: ['LINKS'], timedRelationshipTypes: ['LINKS'], ends: [{ type: 'LINKS', from: 'Alpha', to: 'Alpha' }], mappedEnds: ends.map(({ type, from, to }) => ({ type, from, to })), today: '2026-03-31' });
    const run = budgeted(plenty());
    await lookForMePlan(selection, [], PLAN_CONSTANTS, read)(run.handle);
    expect(run.calls).toContainEqual({ entity: { entityType: 'Alpha', stableId: 'alpha-1' }, neighbourTypes: ['Alpha'], direction: 'any', relationshipTypes: ['LINKS'] });
  });

  it('keep the widening\'s reads within the plan\'s share when a role relationship adds the entity types it joins and a pack pattern is to run', async () => {
    const ends = [{ type: 'LINKS', from: 'Alpha', to: 'Alpha', timed: true as const }, { type: 'LINKS', from: 'Alpha', to: 'Beta' }];
    const read = widenScopeOf(roles(['Beta'], [{ type: 'LINKS', hasTime: true }]), descriptions(['Alpha', 'Beta'], ['LINKS']), ends, [PATTERN] as never, '2026-03-31');
    const run = budgeted(plenty(), (call) => [key('Alpha', `alpha-${call + 2}`)]);
    await lookForMePlan(selection, [PATTERN], PLAN_CONSTANTS, read)(run.handle);
    const made = Math.floor(PLAN_CONSTANTS.widenReads / EXPAND_GATE_READS);
    expect(run.calls).toHaveLength(made);
    expect(run.calls.length * EXPAND_GATE_READS).toBeLessThanOrEqual(PLAN_CONSTANTS.widenReads);
    expect(run.notes).toContainEqual(['widen', { code: 'widening-stopped-at-budget', count: { quality: 'exact', value: made } }]);
  });

  it('let the plan expand along a role relationship when the mapping\'s only role is on relationships and no pattern names an entity type', async () => {
    const ends = [{ type: 'LINKS', from: 'Alpha', to: 'Alpha', timed: true as const }, { type: 'MOVES', from: 'Alpha', to: 'Beta' }];
    const run = budgeted(plenty());
    await lookForMePlan(selection, [], PLAN_CONSTANTS, widenScopeOf(roles([], [{ type: 'LINKS', hasTime: true }]), descriptions(['Alpha', 'Beta'], ['LINKS', 'MOVES']), ends, [], '2026-03-31'))(run.handle);
    expect(run.calls[0]).toEqual({ entity: { entityType: 'Alpha', stableId: 'alpha-1' }, neighbourTypes: ['Alpha'], direction: 'any', relationshipTypes: ['LINKS'] });
    expect(run.notes.filter(([stepKey]) => stepKey === 'widen')).not.toContainEqual(['widen', { code: 'nothing-to-widen-along' }]);
  });

  it('are none without a mapping, and the plan then does not widen and says why', async () => {
    expect(widenScopeOf(undefined, undefined, undefined, [], '2026-03-31')).toEqual({ neighbourTypes: [], relationshipTypes: [], timedRelationshipTypes: [], ends: [], mappedEnds: [], today: '2026-03-31' });
    const run = budgeted(plenty());
    await lookForMePlan(selection, [], PLAN_CONSTANTS, widenScopeOf(undefined, undefined, undefined, [], '2026-03-31'))(run.handle);
    expect(run.calls).toEqual([]);
    expect(run.notes.filter(([stepKey]) => stepKey === 'widen')).toEqual([['widen', { code: 'nothing-to-widen-along' }]]);
  });
});

describe('the widening', () => {
  it('expands from the entities the selection read returned, one neighbour type per call, over the mapping\'s relationship types in either direction, then from what each hop returned, up to the plan\'s hops', async () => {
    const run = budgeted(plenty(), (call) => (call === 0 ? [key('Beta', 'beta-1'), key('Beta', 'beta-1'), key('Alpha', 'alpha-1')] : []));
    await lookForMePlan(selection, [], UNCAPPED, scope({ neighbourTypes: ['Beta', 'Gamma'] }))(run.handle);
    const anchors = run.calls.map((args) => [(args.entity as { stableId: string }).stableId, args.neighbourTypes]);
    // the selection's entity on each type, then the one new entity of the first hop; the selection's own entity is not read again
    expect(anchors).toEqual([['alpha-1', ['Beta']], ['alpha-1', ['Gamma']], ['beta-1', ['Beta']], ['beta-1', ['Gamma']]]);
    expect(run.calls[0]).toEqual({ entity: { entityType: 'Alpha', stableId: 'alpha-1' }, neighbourTypes: ['Beta'], direction: 'any', relationshipTypes: ['LINKS'] });
  });

  it('reads along only the relationship types that join the entity to the neighbour type, either way round, and makes no call for a neighbour type none joins', async () => {
    const run = budgeted(plenty());
    const ends = [{ type: 'LINKS', from: 'Beta', to: 'Alpha' }, { type: 'MOVES', from: 'Alpha', to: 'Gamma' }];
    await lookForMePlan(selection, [], PLAN_CONSTANTS, scope({ neighbourTypes: ['Alpha', 'Beta', 'Gamma'], relationshipTypes: ['LINKS', 'MOVES'], ends }))(run.handle);
    expect(run.calls.map((args) => [args.neighbourTypes, args.relationshipTypes])).toEqual([[['Beta'], ['LINKS']], [['Gamma'], ['MOVES']]]);
    // without the ends of the mapping nothing says what joins what, and nothing is read
    const none = budgeted(plenty());
    await lookForMePlan(selection, [], PLAN_CONSTANTS, scope({ ends: [] }))(none.handle);
    expect(none.calls).toEqual([]);
    expect(none.notes.filter(([stepKey]) => stepKey === 'widen')).toEqual([['widen', { code: 'nothing-to-widen-along' }]]);
  });

  it('says it had no entity to widen from when the selection read returned none, and makes no call', async () => {
    const run = budgeted(plenty());
    const relationshipsOnly: PlanSelection = { entities: [], relationships: [{ sourceId: SOURCE, type: 'LINKS', from: 'Alpha', to: 'Beta', stableId: 'l-1' }] as never };
    await lookForMePlan(relationshipsOnly, [], PLAN_CONSTANTS, scope())({ ...run.handle, step: async (stepKey, request) => (stepKey === 'read-selection' ? { ok: true, text: '', stepId: 's0', outcome: 'ok', references: [], findings: [] } : run.handle.step(stepKey, request)) });
    expect(run.calls).toEqual([]);
    expect(run.notes.filter(([stepKey]) => stepKey === 'widen')).toEqual([['widen', { code: 'no-entity-to-widen-from' }]]);
  });

  it('notes no reason when it made a call, even one that returned nothing, while a relationship type of the mapping was left out', async () => {
    const run = budgeted(plenty());
    await lookForMePlan(selection, [], PLAN_CONSTANTS, scope())(run.handle);
    expect(run.calls.length).toBeGreaterThan(0);
    expect(run.notes.filter(([stepKey]) => stepKey === 'widen')).toEqual([]);
  });

  it('does not read an entity again in a time window when its read over all the relationship types counted none exactly, since a window holds no more', async () => {
    const run = budgeted(plenty(), (call) => (call === 0 ? [] : [LINK]));
    const two: PlanSelection = { entities: [{ sourceId: SOURCE, entityType: 'Alpha', stableId: 'alpha-1' }, { sourceId: SOURCE, entityType: 'Alpha', stableId: 'alpha-2' }], relationships: [] };
    await lookForMePlan(two, [], WINDOWED, scope({ relationshipTypes: ['LINKS', 'MOVES'], timedRelationshipTypes: ['MOVES'] }))({ ...run.handle, step: async (stepKey, request) => (stepKey === 'read-selection' ? { ok: true, text: '', stepId: 's0', outcome: 'ok', references: [key('Alpha', 'alpha-1'), key('Alpha', 'alpha-2')], findings: [] } : run.handle.step(stepKey, request)) });
    // alpha-1 counted none, so only alpha-2 is read again in each window
    expect(run.calls.filter((args) => args.from !== undefined).map((args) => (args.entity as { stableId: string }).stableId)).toEqual(['alpha-2', 'alpha-2']);
  });

  describe('says it widened to none only when it can know the selected entities have no relationship', () => {
    const WHOLE = { neighbourTypes: ['Alpha', 'Beta', 'Gamma'], relationshipTypes: ['LINKS', 'MOVES'] };
    const widened = (notes: readonly [string, unknown][]) => notes.some(([stepKey, outcome]) => stepKey === 'widen' && (outcome as { code: string }).code === 'widened-to-none');

    it('notes it when the widening ran to the end along every relationship type the mapping lists for the entity, the selection read returned every entity and each expansion counted none exactly', async () => {
      const run = budgeted(plenty());
      await lookForMePlan(selection, [], UNCAPPED, scope(WHOLE))(run.handle);
      expect(run.calls.length).toBeGreaterThan(0);
      expect(run.notes.filter(([stepKey]) => stepKey === 'widen')).toEqual([['widen', { code: 'widened-to-none' }]]);
    });

    it.each([
      ['a relationship type of the mapping was left out', () => ({ run: budgeted(plenty()), constants: UNCAPPED, over: { ...WHOLE, relationshipTypes: ['LINKS'] } })],
      ['the widening stopped at the budget', () => ({ run: budgeted(fit(1)), constants: PLAN_CONSTANTS, over: WHOLE })],
      ['an expansion returned a key', () => ({ run: budgeted(plenty(), (call) => (call === 0 ? [key('Beta', 'beta-1')] : [])), constants: UNCAPPED, over: WHOLE })],
      ['an expansion was refused', () => ({ run: budgeted(plenty(), (call) => (call === 0 ? { ok: false, code: 'invalid-outcome' } : [])), constants: UNCAPPED, over: WHOLE })],
      ['an expansion counted none only as a lower bound', () => ({ run: budgeted(plenty(), () => ({ ok: true, text: '', stepId: 'sx', outcome: 'ok', references: [], findings: [], coverage: ['lowerBound'] })), constants: UNCAPPED, over: WHOLE })],
      ['an expansion was partial', () => ({ run: budgeted(plenty(), () => ({ ok: true, text: '', stepId: 'sx', outcome: 'partial', references: [], findings: [], coverage: ['exact'] })), constants: UNCAPPED, over: WHOLE })],
    ] as const)('does not note it when %s', async (_name, make) => {
      const { run, constants, over } = make();
      await lookForMePlan(selection, [], constants, scope(over))(run.handle);
      expect(widened(run.notes)).toBe(false);
    });

    it('does not note it when the selection read did not return every selected entity', async () => {
      const run = budgeted(plenty());
      const two: PlanSelection = { entities: [{ sourceId: SOURCE, entityType: 'Alpha', stableId: 'alpha-1' }, { sourceId: SOURCE, entityType: 'Alpha', stableId: 'alpha-2' }], relationships: [] };
      await lookForMePlan(two, [], UNCAPPED, scope(WHOLE))(run.handle);
      expect(widened(run.notes)).toBe(false);
    });

    it('counts as selected, for a person a type is hidden from, the entities the read returned', async () => {
      const run = budgeted(plenty());
      const two: PlanSelection = { entities: [{ sourceId: SOURCE, entityType: 'Alpha', stableId: 'alpha-1' }, { sourceId: SOURCE, entityType: 'Alpha', stableId: 'alpha-2' }], relationships: [] };
      await lookForMePlan(two, [], UNCAPPED, scope(WHOLE), undefined, undefined, true)(run.handle);
      expect(widened(run.notes), 'widened to none by the entities the read returned').toBe(true);
    });
  });

  it('with the plan\'s own constants makes no windowed read on a mapping whose relationship types carry a time, so no read counts back from the run\'s day', async () => {
    const run = budgeted(plenty(), (call) => (call === 0 ? [LINK] : []));
    await lookForMePlan(selection, [], { ...PLAN_CONSTANTS, widenReads: 1_000 }, scope({ relationshipTypes: ['LINKS', 'MOVES'], timedRelationshipTypes: ['MOVES'] }))(run.handle);
    expect(PLAN_CONSTANTS.widenWindowsDays).toEqual([]);
    expect(run.calls).toEqual([{ entity: { entityType: 'Alpha', stableId: 'alpha-1' }, neighbourTypes: ['Beta'], direction: 'any', relationshipTypes: ['LINKS', 'MOVES'] }]);
  });

  it('reads again in each time window over the relationship types that carry a time, the window ending on the run\'s day', async () => {
    const run = budgeted(plenty(), (call) => (call === 0 ? [LINK] : []));
    await lookForMePlan(selection, [], WINDOWED, scope({ relationshipTypes: ['LINKS', 'MOVES'], timedRelationshipTypes: ['MOVES'] }))(run.handle);
    expect(run.calls).toEqual([
      { entity: { entityType: 'Alpha', stableId: 'alpha-1' }, neighbourTypes: ['Beta'], direction: 'any', relationshipTypes: ['LINKS', 'MOVES'] },
      { entity: { entityType: 'Alpha', stableId: 'alpha-1' }, neighbourTypes: ['Beta'], direction: 'any', relationshipTypes: ['MOVES'], from: '2025-12-31T00:00:00Z', to: '2026-03-31T00:00:00Z' },
      { entity: { entityType: 'Alpha', stableId: 'alpha-1' }, neighbourTypes: ['Beta'], direction: 'any', relationshipTypes: ['MOVES'], from: '2025-03-31T00:00:00Z', to: '2026-03-31T00:00:00Z' },
    ]);
  });

  it.each([
    ['reads', (left: Left) => ({ ...left, reads: left.reads - 1 })],
    ['entries', (left: Left) => ({ ...left, entries: left.entries - 1 })],
    ['references', (left: Left) => ({ ...left, references: left.references - 1 })],
  ])('admits a call whose %s fit exactly, and one short stops the widening with a note that counts the calls made', async (_dimension, short) => {
    const exact = budgeted(fit(1), () => []);
    await lookForMePlan(selection, [], PLAN_CONSTANTS, scope())(exact.handle);
    expect(exact.calls).toHaveLength(1);
    expect(exact.notes.filter(([stepKey]) => stepKey === 'widen')).toEqual([]);
    // the first call returns a full page, so each dimension is spent as the admission counts it
    const page = Array.from({ length: 1 + 2 * PLAN_CONSTANTS.widenPage }, (_unused, index) => key('Beta', `beta-${index}`));
    const over = budgeted(short(fit(2)), (call) => (call === 0 ? page : []));
    await lookForMePlan(selection, [], PLAN_CONSTANTS, scope())(over.handle);
    expect(over.calls).toHaveLength(1);
    expect(over.notes).toContainEqual(['widen', { code: 'widening-stopped-at-budget', count: { quality: 'exact', value: 1 } }]);
  });

  it('with a pack pattern to run, spends no more than the plan\'s share of the reads however many the run has, so the patterns keep the rest, and says it stopped', async () => {
    const run = budgeted(plenty(), (call) => [key('Beta', `beta-${call}`)]);
    await lookForMePlan(selection, [PATTERN], PLAN_CONSTANTS, scope({ neighbourTypes: ['Beta', 'Gamma'] }))(run.handle);
    const made = Math.floor(PLAN_CONSTANTS.widenReads / EXPAND_GATE_READS);
    expect(made).toBeGreaterThan(0);
    expect(run.calls).toHaveLength(made);
    expect(run.notes).toContainEqual(['widen', { code: 'widening-stopped-at-budget', count: { quality: 'exact', value: made } }]);
  });

  it('with no pack pattern to run, also spends the patterns\' share, within the run\'s admission and the reads reserved after it, and says it stopped', async () => {
    const left = plenty();
    left.reads = 40;
    const run = budgeted(left, (call) => [key('Beta', `beta-${call}`)]);
    await lookForMePlan(selection, [], PLAN_CONSTANTS, scope({ neighbourTypes: ['Beta', 'Gamma'] }))(run.handle);
    expect(run.calls.length).toBeGreaterThan(Math.floor(PLAN_CONSTANTS.widenReads / EXPAND_GATE_READS));
    expect(left.reads).toBeGreaterThanOrEqual(PLAN_CONSTANTS.readsReserve);
    expect(run.notes).toContainEqual(['widen', { code: 'widening-stopped-at-budget', count: { quality: 'exact', value: run.calls.length } }]);
  });

  it('reads every entity of a hop over all its relationship types before it reads any of them again in a time window', async () => {
    const run = budgeted(plenty(), () => [LINK]);
    const two: PlanSelection = { entities: [{ sourceId: SOURCE, entityType: 'Alpha', stableId: 'alpha-1' }, { sourceId: SOURCE, entityType: 'Alpha', stableId: 'alpha-2' }], relationships: [] };
    await lookForMePlan(two, [], WINDOWED, scope({ relationshipTypes: ['LINKS', 'MOVES'], timedRelationshipTypes: ['MOVES'] }))({ ...run.handle, step: async (stepKey, request) => (stepKey === 'read-selection' ? { ok: true, text: '', stepId: 's0', outcome: 'ok', references: [key('Alpha', 'alpha-1'), key('Alpha', 'alpha-2')], findings: [] } : run.handle.step(stepKey, request)) });
    expect(run.calls.map((args) => [(args.entity as { stableId: string }).stableId, args.from ?? 'all'])).toEqual([
      ['alpha-1', 'all'],
      ['alpha-2', 'all'],
      ['alpha-1', '2025-12-31T00:00:00Z'],
      ['alpha-2', '2025-12-31T00:00:00Z'],
      ['alpha-1', '2025-03-31T00:00:00Z'],
      ['alpha-2', '2025-03-31T00:00:00Z'],
    ]);
  });

  it('gives every selected entity its first expansion, along what joins it to its own type, before any entity gets a second, so a short budget reaches the whole selection', async () => {
    const four: PlanSelection = { entities: [1, 2, 3, 4].map((n) => ({ sourceId: SOURCE, entityType: 'Alpha', stableId: `alpha-${n}` })), relationships: [] };
    const run = budgeted(fit(4), () => [LINK]);
    await lookForMePlan(four, [], PLAN_CONSTANTS, scope({ neighbourTypes: ['Beta', 'Gamma', 'Alpha'], relationshipTypes: ['LINKS', 'MOVES'] }))({ ...run.handle, step: async (stepKey, request) => (stepKey === 'read-selection' ? { ok: true, text: '', stepId: 's0', outcome: 'ok', references: four.entities.map((entity) => key('Alpha', entity.stableId)), findings: [] } : run.handle.step(stepKey, request)) });
    expect(run.calls.map((args) => [(args.entity as { stableId: string }).stableId, args.neighbourTypes])).toEqual([
      ['alpha-1', ['Alpha']],
      ['alpha-2', ['Alpha']],
      ['alpha-3', ['Alpha']],
      ['alpha-4', ['Alpha']],
    ]);
    expect(run.notes).toContainEqual(['widen', { code: 'widening-stopped-at-budget', count: { quality: 'exact', value: 4 } }]);
    // with more budget, the second round goes over every entity again, one other neighbour type each
    const more = budgeted(fit(8), () => [LINK]);
    await lookForMePlan(four, [], PLAN_CONSTANTS, scope({ neighbourTypes: ['Beta', 'Gamma', 'Alpha'], relationshipTypes: ['LINKS', 'MOVES'] }))({ ...more.handle, step: async (stepKey, request) => (stepKey === 'read-selection' ? { ok: true, text: '', stepId: 's0', outcome: 'ok', references: four.entities.map((entity) => key('Alpha', entity.stableId)), findings: [] } : more.handle.step(stepKey, request)) });
    expect(more.calls.slice(4).map((args) => [(args.entity as { stableId: string }).stableId, args.neighbourTypes])).toEqual([
      ['alpha-1', ['Beta']],
      ['alpha-2', ['Beta']],
      ['alpha-3', ['Beta']],
      ['alpha-4', ['Beta']],
    ]);
  });

  it('says the widening was cut when an expansion read only part of its neighbours or was refused, so the analyses count a lower bound, and says nothing of the kind when each read whole', async () => {
    const partial = budgeted(plenty(), (call) => (call === 0 ? { ok: true, text: '', stepId: 'sp', outcome: 'partial', references: [LINK], findings: [], coverage: ['lowerBound'] } : [LINK]));
    await lookForMePlan(selection, [], PLAN_CONSTANTS, scope())(partial.handle);
    expect(partial.notes).toContainEqual(['widen', { code: 'widening-cut' }]);
    const refused = budgeted(plenty(), (call) => (call === 0 ? { ok: false, code: 'invalid-outcome' } as StepAnswer : [LINK]));
    await lookForMePlan(selection, [], PLAN_CONSTANTS, scope())(refused.handle);
    expect(refused.notes).toContainEqual(['widen', { code: 'widening-cut' }]);
    const whole = budgeted(plenty(), () => [LINK]);
    await lookForMePlan(selection, [], PLAN_CONSTANTS, scope())(whole.handle);
    expect(whole.notes.map(([, outcome]) => (outcome as { code: string }).code)).not.toContain('widening-cut');
  });

  it.each([
    [6, 0],
    [10, 0],
    [40, 4],
  ])('with a budget of %i reads makes %i expansions, then says it stopped and how many it made', async (reads, made) => {
    const run = budgeted({ ...plenty(), reads }, (call) => [key('Beta', `beta-${call}`)]);
    await lookForMePlan(selection, [], UNCAPPED, scope({ neighbourTypes: ['Beta', 'Gamma'] }))(run.handle);
    expect(run.calls).toHaveLength(made);
    expect(run.notes).toContainEqual(['widen', { code: 'widening-stopped-at-budget', count: { quality: 'exact', value: made } }]);
  });

  it('keeps the reads reserved for the phases after it: the widening never spends them', async () => {
    const left = plenty();
    left.reads = 1 + 3 * EXPAND_GATE_READS + PLAN_CONSTANTS.readsReserve - 1;
    const run = budgeted(left, (call) => [key('Beta', `beta-${call}`)]);
    await lookForMePlan(selection, [], PLAN_CONSTANTS, scope())(run.handle);
    expect(run.calls).toHaveLength(2);
    expect(left.reads).toBeGreaterThanOrEqual(PLAN_CONSTANTS.readsReserve);
  });

  it('goes on after a refused call, and takes no further read once the run has ended or waits', async () => {
    const refused = budgeted(plenty(), (call) => (call === 0 ? { ok: false, code: 'invalid-outcome' } : []));
    await lookForMePlan(selection, [], PLAN_CONSTANTS, scope({ neighbourTypes: ['Beta', 'Gamma'] }))(refused.handle);
    expect(refused.calls).toHaveLength(2);
    for (const code of ['run-stopped', 'run-waiting'] as const) {
      const stopped = budgeted(plenty(), () => ({ ok: false, code }));
      await lookForMePlan(selection, [], PLAN_CONSTANTS, scope({ neighbourTypes: ['Beta', 'Gamma'] }))(stopped.handle);
      expect(stopped.calls).toHaveLength(1);
    }
  });

  it('makes no further call once the run is cancelled', async () => {
    const run = budgeted(plenty(), () => {
      run.controller.abort();
      return [key('Beta', 'beta-1')];
    });
    await lookForMePlan(selection, [], PLAN_CONSTANTS, scope({ neighbourTypes: ['Beta', 'Gamma'] }))(run.handle);
    expect(run.calls).toHaveLength(1);
  });
});
