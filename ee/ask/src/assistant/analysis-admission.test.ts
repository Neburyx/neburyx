import { parseAuditDetail } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { SHAPES, analysisRig, node, rolesOf } from '../testing/analysis-rig.js';

const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

describe.each(SHAPES)('the admission of the reads an analysis makes of its input, $name', (s) => {
  const nodes = (count: number) => Array.from({ length: count }, (_, index) => node(s.party, `adm${index}`));
  const emptyReading = { edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact' as const, value: 0, scope: 'page' }, uncounted: 0 };
  const budgetNames = (step: ReturnType<typeof stepOf>) => step?.parameters?.find((parameter) => parameter.name === 'budgetDimension');

  it('lets two preparations overlap never: with one concurrent read allowed the second is stopped by that ceiling with no read, and the slot is free again when the first ends', async () => {
    const hold: { release: () => void } = { release: () => undefined };
    const gate = new Promise<void>((resolve) => (hold.release = resolve));
    let inFlight = 0;
    let most = 0;
    const entities = nodes(3);
    const rig = analysisRig({
      nodes: entities,
      edges: [],
      roles: rolesOf(s),
      reader: async (refs) => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        await gate;
        inFlight -= 1;
        return { ...emptyReading, nodes: entities.filter((entity) => refs.entities.some((ref) => ref.stableId === entity.ref.stableId)) };
      },
    });
    const first = rig.call('find_cycles', {});
    await settle();
    const second = await rig.call('rank_and_group', {});
    expect(second.result).toEqual({ status: 'refused', code: 'budget' });
    expect(rig.reads).toHaveLength(1);
    expect(rig.dispatch.counts()).toMatchObject({ reads: 1, reached: 'concurrent-reads' });
    expect(stepOf(rig.events[0])).toMatchObject({ tool: 'rank_and_group', outcome: 'refused', codes: ['budget'] });
    expect(budgetNames(stepOf(rig.events[0]))).toEqual({ name: 'budgetDimension', names: ['concurrent-reads'] });
    hold.release();
    // the input holds entities and no relationship, so each run answers partial for that, and only that
    expect((await first).result).toMatchObject({ status: 'partial', omitted: [{ code: 'no-relationship-read' }] });
    expect(most).toBe(1);
    expect((await rig.call('find_cycles', {})).result).toMatchObject({ status: 'partial', omitted: [{ code: 'no-relationship-read' }] });
    expect(rig.reads).toHaveLength(2);
  });

  it('frees the slot of a read that failed, so the next preparation is admitted', async () => {
    let fail = true;
    const entities = nodes(2);
    const rig = analysisRig({
      nodes: entities,
      edges: [],
      roles: rolesOf(s),
      reader: () => (fail ? Promise.reject(new Error('read broke')) : { ...emptyReading, nodes: entities }),
    });
    expect((await rig.call('find_cycles', {})).result).toEqual({ status: 'failed', code: 'unexpected-error' });
    fail = false;
    expect((await rig.call('find_cycles', {})).result).toMatchObject({ status: 'partial', omitted: [{ code: 'no-relationship-read' }] });
  });

  describe.each([
    ['turn', { burn: 399 }],
    ['run', { burn: 0, runCeilings: { reads: 1 } }],
  ] as const)('a %s read limit that stops a later chunk', (_name, setup) => {
    it('returns what the first chunk gave as partial with a budget omission, names the ceiling in the state and the event, and says how much was not asked for', async () => {
      const entities = nodes(250);
      const rig = analysisRig({ nodes: entities, edges: [], roles: rolesOf(s), ...('runCeilings' in setup ? { runCeilings: setup.runCeilings } : {}) });
      for (let spent = 0; spent < setup.burn; spent += 1) rig.dispatch.admitRead();
      const { result, text } = await rig.call('find_cycles', {});
      expect(rig.reads).toHaveLength(1);
      expect(result.status).toBe('partial');
      expect(result.omitted).toEqual(expect.arrayContaining([{ code: 'budget' }]));
      expect(text).toContain('150 references were not asked for');
      expect(rig.dispatch.counts().reached).toBe('reads');
      const step = stepOf(rig.events[0]);
      expect(step).toMatchObject({ outcome: 'partial', codes: ['budget', 'no-relationship-read'] });
      expect(budgetNames(step)).toEqual({ name: 'budgetDimension', names: ['reads'] });
      expect(rig.events[0]?.result).toBe('partial');
    });
  });
});
