import { entityViewKey, type AgentCheckedListResponse, type PackPatternList } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunEvents, RunStepEvent } from './audit-reader.js';
import { LIST, PLAN, SOURCE, call, finishedRun, rig, states, step, storeWith, type RigOptions } from './checked-list-test-support.js';
import type { RunRow } from './model.js';

/** Two packs of different shapes: their own entity types, relationship types, patterns and roles. Every value of their data is distinctive, so a search for it can only find a leak. */
interface Pack {
  readonly name: string;
  readonly type: string;
  readonly relationship: string;
  readonly patterns: PackPatternList;
  readonly values: readonly string[];
}

const PACK_ONE: Pack = {
  name: 'pack one',
  type: 'Holder',
  relationship: 'SHARES_DEVICE',
  patterns: {
    version: LIST,
    patterns: [
      { id: 'one-a', label: 'Holders sharing a device', anchorType: 'Holder', form: { kind: 'preset', template: 'shared-attribute', parameters: {} } },
      { id: 'one-b', label: 'Holders in a short ring', anchorType: 'Holder', form: { kind: 'preset', template: 'shared-attribute', parameters: {} } },
    ],
  },
  values: ['HOLDER-VAL-7731', 'HOLDER-VAL-7732', 'HOLDER-VAL-7733', 'DEVICE-VAL-0091'],
};

const PACK_TWO: Pack = {
  name: 'pack two',
  type: 'Shipment',
  relationship: 'ROUTED_VIA',
  patterns: {
    version: LIST,
    patterns: [
      { id: 'two-a', label: 'Shipments through one depot', anchorType: 'Shipment', form: { kind: 'preset', template: 'shared-attribute', parameters: {} } },
      { id: 'two-b', label: 'Shipments returned in a loop', anchorType: 'Shipment', form: { kind: 'preset', template: 'shared-attribute', parameters: {} } },
    ],
  },
  values: ['SHIP-VAL-5501', 'SHIP-VAL-5502', 'SHIP-VAL-5503', 'DEPOT-VAL-4410'],
};

const keyOf = (pack: Pack, value: string): string => entityViewKey({ sourceId: SOURCE, entityType: pack.type, stableId: value });
const edgeOf = (pack: Pack, value: string): string => JSON.stringify(['edge', SOURCE, 'stored', pack.relationship, pack.values[0], pack.values[1], value]);

/** A finished run on the pack's data: every check of the first proof, both patterns called, the widening reading a relationship of the pack. */
function finishedOn(pack: Pack, over: Partial<RunRow> = {}): RunRow {
  const [first = '', second = '', third = '', fourth = ''] = pack.values;
  return finishedRun({
    patternsConsidered: 2,
    summary: [
      step('read-selection', 'done'),
      step('widen', 'partial'),
      step('run-patterns', 'done', [
        { code: 'pattern-called', position: 0, stepId: 'p0' },
        { code: 'pattern-called', position: 1, stepId: 'p1' },
      ]),
      step('find-cycles', 'failed'),
      step('rank-and-group', 'done', undefined, true),
      step('flow-summary', 'not run', [{ code: 'over-allowance' }]),
      step('shared-identifiers', 'not run', [{ code: 'not-mapped' }]),
    ],
    entries: [
      call('s1', 'read-selection', 'ok', { references: [keyOf(pack, first)] }),
      call('w1', 'widen', 'ok', { references: [keyOf(pack, second), edgeOf(pack, fourth)] }),
      call('w2', 'widen', 'partial', { references: [keyOf(pack, third)], codes: ['page-limit'] }),
      call('p0', 'run-patterns', 'ok', { kind: 'pattern', tool: 'pack_pattern_0', references: [keyOf(pack, first), keyOf(pack, second)] }),
      call('p1', 'run-patterns', 'ok', { kind: 'pattern', tool: 'pack_pattern_1', references: [keyOf(pack, third)] }),
      call('c1', 'find-cycles', 'failed', { kind: 'analysis', codes: ['deadline'] }),
      call('r1', 'rank-and-group', 'ok', { kind: 'analysis', references: [keyOf(pack, first)] }),
    ],
    leads: [{ reason: 'shared-connection', references: [keyOf(pack, first)], finding: { position: 0, partial: false, notDone: [], size: { quality: 'exact', value: 1 } } }],
    ...over,
  });
}

/** The same run stopped at the time limit after its patterns: a partial result read from its record. */
const partialOn = (pack: Pack): RunRow =>
  finishedOn(pack, {
    state: 'limit-reached',
    cause: 'time',
    summary: [
      step('read-selection', 'done'),
      step('widen', 'partial'),
      step('run-patterns', 'done', [
        { code: 'pattern-called', position: 0, stepId: 'p0' },
        { code: 'pattern-called', position: 1, stepId: 'p1' },
      ]),
      step('find-cycles', 'stopped'),
      step('rank-and-group', 'not run', undefined, true),
      step('flow-summary', 'not run'),
      step('shared-identifiers', 'not run', [{ code: 'not-mapped' }]),
    ],
    entries: finishedOn(pack).entries.filter((entry) => entry.stepKey !== 'find-cycles' && entry.stepKey !== 'rank-and-group'),
    leads: [],
  });

const event = (stepId: string, tool: string, outcome: string, codes?: string[]): RunStepEvent => ({ stepId, tool, outcome, ...(codes === undefined ? {} : { codes }) });

/** The same run cancelled while its first pattern ran: its record cleared, its audit events left; the failed read of the selection is on the audit path too. */
const cancelledOn = (pack: Pack): RunRow =>
  finishedOn(pack, {
    state: 'cancelled',
    cause: 'cancelled-by-user',
    recordCleared: true,
    planVersion: '',
    entries: [],
    leads: [],
    summary: [
      step('read-selection', 'failed'),
      step('widen', 'done'),
      step('run-patterns', 'stopped'),
      step('find-cycles', 'not run'),
      step('rank-and-group', 'not run', undefined, true),
      step('flow-summary', 'not run'),
      step('shared-identifiers', 'not run', [{ code: 'not-mapped' }]),
    ],
  });
const CANCELLED_EVENTS: RunEvents = {
  started: { planVersion: PLAN },
  closed: { state: 'cancelled', cause: 'cancelled-by-user', steps: 3, refusedSteps: 0, unconfirmedSteps: 0 },
  duplicateSteps: 0,
  steps: [event('s1', 'get_elements', 'failed', ['unexpected-error']), event('w1', 'expand', 'ok'), event('p0', 'pack_pattern_0', 'cancelled')],
};

const RUNS: ReadonlyArray<{ readonly name: string; readonly row: (pack: Pack) => RunRow; readonly options: RigOptions }> = [
  { name: 'a finished run', row: finishedOn, options: {} },
  { name: 'a partial run', row: partialOn, options: {} },
  { name: 'an ended run', row: cancelledOn, options: { events: CANCELLED_EVENTS } },
];

const displayOf = (pack: Pack, row: RunRow, options: RigOptions = {}) => rig(storeWith(row), { patterns: pack.patterns, ...options });

/** What each check of a list is: its state, reason, codes and figure kinds, with no number and no label. */
const shapeOf = (answer: AgentCheckedListResponse) =>
  answer.items.map((item) => ({ checkId: item.checkId, state: item.state, reason: item.reason, notDone: item.notDone, failure: item.failure, figures: item.figures.map((figure) => `${figure.kind}:${figure.unit}:${figure.count.quality}`) }));

describe('the checked list holds for any data model', () => {
  for (const { name, row, options } of RUNS) {
    it(`builds the same list for ${name} on two packs of different shapes, each with its own names`, async () => {
      const one = await displayOf(PACK_ONE, row(PACK_ONE), options).list();
      const two = await displayOf(PACK_TWO, row(PACK_TWO), options).list();
      expect(shapeOf(one)).toEqual(shapeOf(two));
      expect(one.counts).toEqual(two.counts);
      const labels = (answer: AgentCheckedListResponse) => answer.items.filter((item) => item.label !== undefined).map((item) => item.label);
      expect(labels(one)).toEqual(PACK_ONE.patterns.patterns.map((pattern) => pattern.label));
      expect(labels(two)).toEqual(PACK_TWO.patterns.patterns.map((pattern) => pattern.label));
    });
  }
});

describe('no value reaches anything a display of the list produces', () => {
  let logged: string[] = [];
  beforeEach(() => {
    logged = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(JSON.stringify(args)));
  });
  afterEach(() => vi.restoreAllMocks());

  for (const pack of [PACK_ONE, PACK_TWO]) {
    it(`finds no value, type or reference of ${pack.name} in the answers, the refusals or the logs of every display`, async () => {
      const outputs: string[] = [];
      for (const { row, options } of RUNS) {
        for (const extra of [{}, { scope: { mask: true } }, { hidden: new Set([keyOf(pack, pack.values[0] ?? '')]) }, { planVersion: 'plan.2' }] satisfies RigOptions[]) outputs.push(JSON.stringify(await displayOf(pack, row(pack), { ...options, ...extra }).list()));
        const refusal = await displayOf(pack, row(pack), { ...options, resolution: 'not-available' }).refusal();
        outputs.push(JSON.stringify(refusal));
      }
      outputs.push(JSON.stringify(await displayOf(pack, { ...finishedOn(pack), state: 'running', endedAtMs: undefined }).refusal()));
      const searched = [...outputs, ...logged].join('\n');
      // the canary: a reference written as the record holds it carries the value, so the search below would find one that leaked
      expect(JSON.stringify([keyOf(pack, pack.values[0] ?? '')])).toContain(pack.values[0]);
      for (const value of pack.values) expect(searched).not.toContain(value);
      // the pack's own labels may name its types in a word of their own ("Holders sharing a device"); the type itself, as the mapping names it, may not appear
      expect(searched).not.toMatch(new RegExp(`\\b${pack.type}\\b`));
      expect(searched).not.toContain(pack.relationship);
      expect(searched).not.toContain(keyOf(pack, pack.values[0] ?? ''));
    });
  }
});

describe('a changed binding, a withheld reference and a lost access change only what the display rule says', () => {
  it('keeps every state under each change, withholds figures only as the display rule says, refuses a lost access and writes nothing', async () => {
    const row = finishedOn(PACK_ONE);
    const before = structuredClone(row);
    const store = storeWith(row);
    const at = (options: RigOptions) => rig(store, { patterns: PACK_ONE.patterns, ...options });
    const unchanged = at({});
    const current = await unchanged.list();
    expect(unchanged.reads.gate).toBe(1);

    const changed = at({ scope: { mappingVersion: 'm2' } });
    const stale = await changed.list();
    expect(stale.items.map(({ checkId, state, reason }) => ({ checkId, state, reason }))).toEqual(current.items.map(({ checkId, state, reason }) => ({ checkId, state, reason })));
    expect(stale.items.flatMap((item) => item.figures).every((figure) => figure.kind === 'fixed')).toBe(true);
    expect(changed.reads.gate).toBe(0);

    const withheld = at({ hidden: new Set([keyOf(PACK_ONE, PACK_ONE.values[0] ?? '')]) });
    const fewer = await withheld.list();
    expect(fewer.items.map((item) => item.state)).toEqual(current.items.map((item) => item.state));
    for (const item of fewer.items) {
      const before = current.items.find((each) => each.checkId === item.checkId);
      for (const figure of item.figures) expect(['fixed', 'read', 'source', 'finding', 'work']).toContain(figure.kind);
      expect(item.figures.length).toBeLessThanOrEqual(before?.figures.length ?? 0);
    }
    expect(JSON.stringify(fewer)).not.toMatch(/hidden|withheld|removed|masked|stale/i);
    expect(withheld.reads.gate).toBe(1);

    const lost = at({ resolution: 'not-available' });
    expect(await lost.refusal()).toEqual({ code: 'NOT_FOUND', reason: undefined });
    expect(lost.reads.gate).toBe(0);

    expect(store.rows.get(row.id)).toEqual(before);
  });
});

describe('the feature’s Done-when on the fixture run', () => {
  it('a skipped step never reads as completed, and each check of the first proof is in its own state', async () => {
    const answer = await rig(storeWith(finishedRun())).list();
    expect(states(answer)).toMatchObject({
      'read-selection': 'completed',
      widen: 'partial',
      'run-patterns:0': 'completed',
      'find-cycles': 'failed',
      'flow-summary': 'not-run/over-limit',
      'shared-identifiers': 'not-run/not-mapped',
    });
    expect(answer.items.filter((item) => item.state === 'completed').map((item) => item.checkId)).not.toContain('flow-summary');
  });

  it('a failed read is failed on the audit path too', async () => {
    const answer = await displayOf(PACK_ONE, cancelledOn(PACK_ONE), { events: CANCELLED_EVENTS }).list();
    expect(answer.source).toBe('audit');
    expect(states(answer)['read-selection']).toBe('failed');
  });

  it('a stale binding withholds the figures without saying so', async () => {
    const stale = await rig(storeWith(finishedRun()), { scope: { policyVersion: 'p2' } }).list();
    const current = await rig(storeWith(finishedRun())).list();
    expect(Object.keys(stale).sort()).toEqual(Object.keys(current).sort());
    expect(JSON.stringify(stale)).not.toMatch(/stale|binding|withheld|hidden/i);
  });
});
