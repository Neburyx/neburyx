import { parseAuditDetail } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { hostRig, keysTool } from './testing/host-rig.js';
import { STEP_ACTION, type RefusedCall } from './host-dispatch.js';

const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;
const rigWithAnalysis = () => {
  const rig = hostRig();
  rig.dispatch.addTool(keysTool());
  const names = rig.dispatch.offers().map((offer) => offer.name);
  return { ...rig, readName: names.find((name) => name !== 'count_keys' && !name.includes('count')) ?? names[0] ?? '', analysisName: names.find((name) => name.includes('count')) ?? '' };
};
const refuse = (rig: ReturnType<typeof rigWithAnalysis>, refusal: RefusedCall) => rig.dispatch.onRefused(refusal, 'answer');

describe('a call the loop refuses before dispatch writes one step event', () => {
  it('an unknown tool is not-offered with the tool unknown, no kind and no dispatch ID', async () => {
    const rig = rigWithAnalysis();
    await refuse(rig, { reason: 'unknown-tool' });
    expect(rig.events).toHaveLength(1);
    expect(rig.events[0]?.action).toBe(STEP_ACTION);
    expect(stepOf(rig.events[0])).toMatchObject({ outcome: 'not-offered', tool: 'unknown', dispatchId: 'none' });
    expect(stepOf(rig.events[0])?.kind).toBeUndefined();
  });

  it('arguments that do not fit name the field `arguments` only, the offered name and the kind the host holds for it', async () => {
    const rig = rigWithAnalysis();
    await refuse(rig, { reason: 'invalid-arguments', name: rig.analysisName });
    const step = stepOf(rig.events[0]);
    expect(step).toMatchObject({ outcome: 'invalid-arguments', fields: ['arguments'], kind: 'analysis' });
    expect(step?.tool).not.toBe('unknown');
    expect(step?.parameters).toBeUndefined();
  });

  it('a read kept back for the answer is over-ceiling on `calls`, and a call over the tool-call limit on its own label', async () => {
    const rig = rigWithAnalysis();
    await refuse(rig, { reason: 'reserved-for-answer', name: rig.readName });
    await refuse(rig, { reason: 'tool-limit', name: rig.readName });
    expect(rig.events.map((event) => stepOf(event))).toMatchObject([
      { outcome: 'over-ceiling', ceiling: 'calls', kind: 'read' },
      { outcome: 'over-ceiling', ceiling: 'tool-calls', kind: 'read' },
    ]);
  });

  it('a read kept back for the answer names the ceiling the host gives, and the call limit when it gives none', async () => {
    const rig = rigWithAnalysis();
    await rig.dispatch.ledger.recordRefusal({ reason: 'reserved-for-answer', name: rig.readName }, { finalTool: 'answer', kindOf: () => 'read', keptBy: () => 'steps' });
    await rig.dispatch.ledger.recordRefusal({ reason: 'reserved-for-answer', name: rig.readName }, { finalTool: 'answer', kindOf: () => 'read', keptBy: () => undefined });
    expect(rig.events.map((event) => stepOf(event)?.ceiling)).toEqual(['steps', 'calls']);
  });

  it('a call after the turn stopped is refused, with the tool\'s kind', async () => {
    const rig = rigWithAnalysis();
    await refuse(rig, { reason: 'turn-stopped', name: rig.analysisName });
    expect(stepOf(rig.events[0])).toMatchObject({ outcome: 'refused', kind: 'analysis' });
  });

  it('a refusal of the final tool writes nothing, for every reason that names it', async () => {
    const rig = rigWithAnalysis();
    for (const reason of ['invalid-arguments', 'turn-stopped'] as const) await refuse(rig, { reason, name: 'answer' });
    expect(rig.events).toHaveLength(0);
  });

  it('a refusal is no step: the counts stay as they were', async () => {
    const rig = rigWithAnalysis();
    await refuse(rig, { reason: 'turn-stopped', name: rig.readName });
    await refuse(rig, { reason: 'unknown-tool' });
    expect(rig.dispatch.counts()).toMatchObject({ steps: 0, rows: 0, reads: 0 });
  });

  it('a writer that refuses rejects with AUDIT_UNAVAILABLE', async () => {
    const rig = hostRig({}, {}, 'rejects');
    await expect(rig.dispatch.onRefused({ reason: 'unknown-tool' }, 'answer')).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });
});
