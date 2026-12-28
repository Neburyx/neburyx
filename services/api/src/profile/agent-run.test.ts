import { agentRunResultResponseSchema, assistantStepAuditDetailSchema, entityViewKey } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { communitySeams } from '../seams/community-seams.js';
import { PACKS } from '../testing/pack-fixtures.js';
import { packRig, STEP_ACTION, TITLE_VALUE, type PackRig } from '../testing/agent-pack-rig.js';

const BUDGET = { reads: 40, entries: 20, timeMs: 60_000 };

/** No persisted row, event, status, log line or error body holds a title value, and the pack's pattern name is only in the label fields of the result's leads and patterns and of the status's calls that did not run. */
async function expectNoValue(rig: PackRig, runId: string): Promise<void> {
  const label = rig.shape.preset.name;
  const answer = await rig.result(runId);
  const body: unknown = answer.json();
  const parsed = agentRunResultResponseSchema.safeParse(body);
  const unlabelled = parsed.success ? { ...parsed.data, leads: parsed.data.leads.map(({ label: _label, ...rest }) => rest), patterns: parsed.data.patterns.map(({ label: _label, ...rest }) => rest) } : body;
  const status = await rig.status(runId);
  const unlabelledStatus = { ...status, steps: status.steps.map((step) => (step.notRun === undefined ? step : { ...step, notRun: step.notRun.map(({ label: _label, ...rest }) => rest) })) };
  const everything = JSON.stringify([rig.store.rows.get(runId), rig.events(runId), unlabelledStatus, rig.app.lines, unlabelled]);
  expect(everything).not.toContain(TITLE_VALUE);
  expect(everything).not.toContain(label);
}

/** One dispatched call, one step event: the run's entries and its step events name the same steps, each once, and the lifecycle's own check of the audit agrees. */
async function expectOneEventPerCall(rig: PackRig, runId: string): Promise<void> {
  const stepIds = rig.events(runId).filter((event) => event.action === STEP_ACTION).map((event) => assistantStepAuditDetailSchema.parse((event.detail as { step?: unknown }).step).stepId);
  expect(new Set(stepIds).size).toBe(stepIds.length);
  expect([...stepIds].sort()).toEqual(rig.store.rows.get(runId)?.entries.map((entry) => entry.stepId).sort());
  expect(await rig.runs().verify(runId)).toBe('complete');
}

describe.each(PACKS.map((pack) => [pack] as const))('a full run of the fixed plan on the %s pack, through the real application with no provider (failure cases first)', (pack) => {
  it('stops at Cancel mid-run: cancelled, no lead released and no further gate call', async () => {
    let release: () => void = () => undefined;
    const rig = await packRig(pack, {}, new Promise<void>((resolve) => (release = resolve)));
    const runId = await rig.begin();
    await vi.waitFor(() => expect(rig.gateCalls.length).toBeGreaterThan(0));
    const cancelled = await rig.app.app.inject({ method: 'POST', url: `${rig.url}/${runId}/cancel`, headers: { 'content-type': 'application/json' }, payload: {} });
    expect(cancelled.statusCode).toBe(200);
    const calls = rig.gateCalls.length;
    release();
    expect((await rig.ended(runId)).state).toBe('cancelled');
    expect(rig.gateCalls).toHaveLength(calls);
    expect(rig.store.rows.get(runId)?.leads ?? []).toEqual([]);
    expect((await rig.result(runId)).statusCode).toBe(404);
    await expectNoValue(rig, runId);
    await rig.stop();
  });

  it('ends within a budget lowered to a few reads with its partial coverage labelled, or limit-reached, and releases no lead before the lead call', async () => {
    const rig = await packRig(pack, { NEBURYX_AGENT_RUN_READS: '3' });
    const runId = await rig.begin();
    const status = await rig.ended(runId);
    // the plan's own end, with what it did not run named in the record (.9), or the lifecycle's limit
    expect(['finished', 'found-nothing', 'limit-reached']).toContain(status.state);
    expect(status.usage.reads.used).toBeLessThanOrEqual(3);
    const row = rig.store.rows.get(runId);
    // a lowered budget leaves the patterns noted over-allowance with their positions, never as checked
    expect(row?.summary.find((step) => step.key === 'run-patterns')?.outcomes?.some((outcome) => outcome.code === 'over-allowance')).toBe(true);
    expect(row?.leads).toEqual([]);
    await expectOneEventPerCall(rig, runId);
    await expectNoValue(rig, runId);
    await rig.stop();
  });

  it('declines a heavy pattern call through the continuation route: not run, declined, no step event for the wait, no model call, and the run goes on', async () => {
    const rig = await packRig(pack, { NEBURYX_AGENT_HEAVY_STEP_PERCENT: '1' });
    const runId = await rig.begin();
    await vi.waitFor(() => expect(rig.runs().waiting(runId)).toBeDefined(), { timeout: 10_000, interval: 10 });
    expect(JSON.stringify(rig.runs().waiting(runId))).not.toMatch(new RegExp(`${TITLE_VALUE}|${rig.shape.preset.name}`));
    const before = rig.events(runId).filter((event) => event.action === STEP_ACTION).length;
    await rig.decide(runId, 'decline');
    // every later pattern call is heavy too: each is declined as it comes, through the same route
    await vi.waitFor(
      async () => {
        if ((await rig.status(runId)).state === 'waiting') await rig.decide(runId, 'decline');
        expect(['running', 'waiting']).not.toContain((await rig.status(runId)).state);
      },
      { timeout: 10_000, interval: 10 },
    );
    const status = await rig.status(runId);
    expect(['finished', 'found-nothing']).toContain(status.state);
    expect(rig.gateCalls.filter((call) => call.startsWith('shared-attribute'))).toEqual([]);
    const patterns = rig.store.rows.get(runId)?.summary.find((step) => step.key === 'run-patterns');
    expect(patterns).toMatchObject({ state: 'not run', reason: 'declined' });
    expect(patterns?.outcomes?.filter((outcome) => outcome.code === 'declined').length).toBeGreaterThan(0);
    expect(rig.events(runId).filter((event) => event.action === STEP_ACTION).length).toBeGreaterThanOrEqual(before);
    expect(rig.events(runId).filter((event) => event.action === 'agent.run.decision').length).toBeGreaterThan(0);
    expect(status.usage.modelCalls).toBe(0);
    expect(rig.model.calls()).toBe(0);
    // while the pack's list is the run's, the declined call is named by its pattern
    expect(status.steps.find((step) => step.key === 'run-patterns')?.notRun?.find((call) => call.position === 0)).toEqual({ position: 0, reason: 'declined', label: rig.shape.preset.name });
    await expectOneEventPerCall(rig, runId);
    await expectNoValue(rig, runId);
    await rig.stop();
  });

  it('confirms a heavy pattern call through the continuation route: it runs once, no model call, and its lead is in the result', async () => {
    const rig = await packRig(pack, { NEBURYX_AGENT_HEAVY_STEP_PERCENT: '1' });
    const runId = await rig.begin();
    await vi.waitFor(
      async () => {
        if ((await rig.status(runId)).state === 'waiting') await rig.decide(runId, 'confirm');
        expect(['running', 'waiting']).not.toContain((await rig.status(runId)).state);
      },
      { timeout: 10_000, interval: 10 },
    );
    const confirmed = await rig.status(runId);
    expect(confirmed.state).toBe('finished');
    expect(confirmed.usage.modelCalls).toBe(0);
    expect(rig.model.calls()).toBe(0);
    expect(rig.events(runId).filter((event) => event.action === 'agent.run.decision').length).toBeGreaterThan(0);
    const result = agentRunResultResponseSchema.parse((await rig.result(runId)).json());
    expect(result.leads.some((lead) => lead.reason === 'repeated-structure')).toBe(true);
    await expectOneEventPerCall(rig, runId);
    await expectNoValue(rig, runId);
    await rig.stop();
  });

  it('returns ranked leads citing only what the run read, with zero model calls, within the plan\'s budget, every call with its one step event', async () => {
    const rig = await packRig(pack);
    const runId = await rig.begin();
    const status = await rig.ended(runId);
    expect(status.state).toBe('finished');
    expect(status.usage.modelCalls).toBe(0);
    expect(rig.events(runId).at(-1)?.detail).toMatchObject({ run: { phase: 'closed', cost: { modelCalls: 0 } } });
    expect(rig.model.calls()).toBe(0);
    const answer = await rig.result(runId);
    expect(answer.statusCode).toBe(200);
    const result = agentRunResultResponseSchema.parse(answer.json());
    expect(result.leads.length).toBeGreaterThan(0);
    expect(result.leads.map((lead) => lead.rank)).toEqual(result.leads.map((_lead, index) => index + 1));
    const lead = result.leads.find((each) => each.reason === 'repeated-structure');
    expect(lead).toMatchObject({ position: 0, label: rig.shape.preset.name, partial: false });
    // every lead cites only keys a step of the run returned
    const row = rig.store.rows.get(runId);
    const read = new Set(row?.entries.flatMap((entry) => entry.references));
    for (const each of result.leads) for (const reference of each.references) expect(read.has(reference)).toBe(true);
    expect(lead?.references).toContain(entityViewKey({ sourceId: rig.source.id, entityType: rig.shape.anchor.type, stableId: 'S-2' }));
    // the plan's budget: charged read units, entries, references and time, never ended by the run's limits
    expect(row?.usage.reads).toBeLessThanOrEqual(BUDGET.reads);
    expect(row?.entries.length).toBeLessThanOrEqual(BUDGET.entries);
    expect(read.size).toBeLessThan(row?.limits.references ?? 0);
    expect((row?.endedAtMs ?? 0) - (row?.startedAtMs ?? 0)).toBeLessThan(BUDGET.timeMs);
    expect(row?.cause).toBeUndefined();
    // the plan widens around the selection at the default limits, however many patterns the pack defines
    expect(row?.entries.filter((entry) => entry.stepKey === 'widen' && entry.tool === 'expand').length).toBeGreaterThan(0);
    await expectOneEventPerCall(rig, runId);
    await expectNoValue(rig, runId);
    await rig.stop();
  });
});

describe('a waiting run whose source the policy cannot decide on', () => {
  it.each([
    ['answers that it could not decide', { allowed: false, reason: 'policy-unavailable' }],
    ['answers in no shape at all', {}],
  ])('is a fault where the policy %s: nothing is sent, the run keeps waiting and no refusal is recorded', async (_form, answer) => {
    const [pack] = PACKS;
    if (pack === undefined) throw new Error('no pack');
    const failing = { on: false };
    const base = communitySeams().policy;
    const policy = { ...base, authorizeSource: (request: Parameters<typeof base.authorizeSource>[0]) => (failing.on ? (Promise.resolve(answer) as ReturnType<typeof base.authorizeSource>) : base.authorizeSource(request)) };
    const rig = await packRig(pack, { NEBURYX_AGENT_HEAVY_STEP_PERCENT: '1' }, undefined, undefined, { policy });
    const runId = await rig.begin();
    await vi.waitFor(() => expect(rig.runs().waiting(runId)).toBeDefined(), { timeout: 10_000, interval: 10 });
    const url = `${rig.url}/${runId}/continuation`;
    const { waitId } = (await rig.app.app.inject({ url })).json() as { waitId: string };
    failing.on = true;
    const confirm = () => rig.app.app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload: { waitId, decision: 'confirm' } });
    for (const refused of [await confirm(), await rig.app.app.inject({ url: `${rig.url}/${runId}` }), await rig.app.app.inject({ url })]) {
      expect(refused.statusCode, refused.body).toBe(500);
      expect(refused.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
    }
    failing.on = false;
    expect(rig.runs().waiting(runId)).toBeDefined();
    expect(rig.durable.filter((event) => event.result === 'denied')).toEqual([]);
    expect((await confirm()).statusCode).toBe(202);
    await rig.stop();
  });

  it('is a fault whichever decision of a request the policy cannot make, the first of them made', async () => {
    const [pack] = PACKS;
    if (pack === undefined) throw new Error('no pack');
    // how many decisions are still made before every later one fails
    const made = { left: Number.POSITIVE_INFINITY };
    const base = communitySeams().policy;
    const policy = { ...base, authorizeSource: (request: Parameters<typeof base.authorizeSource>[0]) => (made.left-- > 0 ? base.authorizeSource(request) : (Promise.resolve({ allowed: false, reason: 'policy-unavailable' }) as ReturnType<typeof base.authorizeSource>)) };
    const rig = await packRig(pack, { NEBURYX_AGENT_HEAVY_STEP_PERCENT: '1' }, undefined, undefined, { policy });
    const runId = await rig.begin();
    await vi.waitFor(() => expect(rig.runs().waiting(runId)).toBeDefined(), { timeout: 10_000, interval: 10 });
    const url = `${rig.url}/${runId}/continuation`;
    const { waitId } = (await rig.app.app.inject({ url })).json() as { waitId: string };
    const sent = [
      () => rig.app.app.inject({ url: `${rig.url}/${runId}` }),
      () => rig.app.app.inject({ url }),
      () => rig.app.app.inject({ method: 'POST' as const, url, headers: { 'content-type': 'application/json' }, payload: { waitId, decision: 'confirm' } }),
    ];
    for (const send of sent) {
      let faults = 0;
      let answered = false;
      for (let left = 1; left < 12 && !answered; left += 1) {
        made.left = left;
        const answer = await send();
        made.left = Number.POSITIVE_INFINITY;
        answered = answer.statusCode < 300;
        if (answered) continue;
        faults += 1;
        // the request's own look fails as the request does; the check of the run's source says the source cannot be read for the run
        expect([[500, 'INTERNAL_ERROR'], [503, 'SOURCE_UNAVAILABLE']], `after ${String(left)} decisions`).toContainEqual([answer.statusCode, (answer.json() as { error: { code: string } }).error.code]);
        expect(rig.runs().waiting(runId), `after ${String(left)} decisions`).toBeDefined();
        expect(rig.durable.filter((event) => event.result === 'denied')).toEqual([]);
      }
      expect(answered).toBe(true);
      expect(faults).toBeGreaterThan(0);
    }
    await rig.stop();
  });
});

describe('a run the policy stops answering for while its steps run', () => {
  it('stops with a fault whichever decision is the first not made: nothing more is read, and no refusal or lost access is recorded', { timeout: 120_000 }, async () => {
    const [pack] = PACKS;
    if (pack === undefined) throw new Error('no pack');
    const base = communitySeams().policy;
    const wrong: unknown[] = [];
    let during = 0;
    for (let allowed = 0, unanswered = true; unanswered; allowed += 1) {
      const made = { left: Number.POSITIVE_INFINITY, failed: false, reads: 0 };
      let reads = (): number => 0;
      const policy = {
        ...base,
        authorizeSource: (request: Parameters<typeof base.authorizeSource>[0]) => {
          if (made.left-- > 0) return base.authorizeSource(request);
          if (!made.failed) made.reads = reads();
          made.failed = true;
          return Promise.resolve({ allowed: false, reason: 'policy-unavailable' }) as ReturnType<typeof base.authorizeSource>;
        },
      };
      const rig = await packRig(pack, {}, undefined, undefined, { policy });
      reads = () => rig.gateCalls.length;
      rig.gateCalls.length = 0;
      made.left = allowed;
      const started = await rig.app.app.inject({ method: 'POST', url: rig.url, headers: { 'content-type': 'application/json', 'idempotency-key': 'agent-run-policy-fault-1' }, payload: { sourceId: rig.source.id, selection: [entityViewKey({ sourceId: rig.source.id, entityType: rig.shape.anchor.type, stableId: 'S-1' })] } });
      const runId = started.statusCode === 200 ? (started.json() as { runId: string }).runId : undefined;
      if (runId !== undefined) await vi.waitFor(() => expect(['running', 'waiting']).not.toContain(rig.store.rows.get(runId)?.state), { timeout: 10_000, interval: 5 });
      unanswered = made.failed;
      const row = runId === undefined ? undefined : rig.store.rows.get(runId);
      const denied = [...rig.durable, ...rig.app.events].filter((event) => event.result === 'denied').map((event) => event.action);
      const lost = JSON.stringify(rig.durable).includes('access-lost');
      if (runId === undefined) {
        if (![500, 503].includes(started.statusCode) || denied.length > 0) wrong.push({ allowed, start: started.statusCode, denied });
      } else if (made.failed) {
        during += 1;
        const more = rig.gateCalls.length - made.reads;
        if (denied.length > 0 || lost || more > 0 || row?.state !== 'failed' || row.cause !== 'access-unchecked') wrong.push({ allowed, state: row?.state, cause: row?.cause, denied, lost, more });
      }
      await rig.stop();
    }
    expect(during).toBeGreaterThan(0);
    expect(wrong).toEqual([]);
  });
});
