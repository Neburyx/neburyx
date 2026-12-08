import { runTraceOf } from '@neburyx/ee-ask';
import { describe, expect, it, vi } from 'vitest';
import type { SchemaReadTally } from '../gate/schema-read-tally.js';
import { PACKS, type Pack } from '../testing/pack-fixtures.js';
import { packRig, type PackRig } from '../testing/agent-pack-rig.js';

const SCHEMA_READ = 'schema-indexes';
const SCHEMA_READ_ACTION = 'source.schema_indexes';
const DATA_CALLS: Record<Pack, number> = { 'banking-fraud': 18, 'insurance-claims': 21 };

/** What a run left: its schema reads and data reads on the source, the schema-read events under its trace, its charged reads and the schema reads its closing event names. */
function figuresOf(rig: PackRig, runId: string, before: number) {
  const calls = rig.app.executor.calls.slice(before).map((call) => call.templateId);
  const closed = rig.events(runId).find((event) => event.action === 'agent.run.closed');
  return {
    schemaReads: calls.filter((id) => id === SCHEMA_READ).length,
    dataCalls: calls.filter((id) => id !== SCHEMA_READ).length,
    events: rig.app.events.filter((event) => event.action === SCHEMA_READ_ACTION && event.traceId === runTraceOf(runId)).length,
    reads: rig.store.rows.get(runId)?.usage.reads,
    closed: (closed?.detail as { run?: { cost?: { schemaReads?: unknown } } } | undefined)?.run?.cost?.schemaReads,
  };
}

async function runOnce(pack: Pack, gate: { readonly schemaReadReuseMs?: number; readonly schemaReadTally?: SchemaReadTally } = {}) {
  const rig = await packRig(pack, {}, undefined, undefined, gate);
  const before = rig.app.executor.calls.length;
  const runId = await rig.begin();
  const status = await rig.ended(runId);
  const figures = figuresOf(rig, runId, before);
  await rig.stop();
  return { state: status.state, statusReads: status.usage.reads.used, ...figures };
}

describe.each(PACKS.map((pack) => [pack] as const))('the schema reads of one agent run on the %s pack', (pack) => {
  it('reads the schema once for the whole run, names that one read exactly on its closing event, and leaves the data reads and the charged reads as they were', async () => {
    const run = await runOnce(pack);
    expect(run).toEqual({ state: 'finished', statusReads: 24, schemaReads: 1, dataCalls: DATA_CALLS[pack], events: 1, reads: 24, closed: { quality: 'exact', value: 1 } });
  });

  it('reads the schema before every data request when the reuse is off, which the test above would catch, and still names each read on the closing event', async () => {
    const run = await runOnce(pack, { schemaReadReuseMs: 0 });
    expect(run).toMatchObject({ state: 'finished', schemaReads: 15, events: 15, dataCalls: DATA_CALLS[pack], reads: 24, closed: { quality: 'exact', value: 15 } });
  });

  it('names 0 on the closing event when the count never counts, which the first test would catch', async () => {
    const silent: SchemaReadTally = { track: () => ({ count: () => 0, release: () => undefined }), settled: () => undefined };
    const run = await runOnce(pack, { schemaReadTally: silent });
    expect(run).toMatchObject({ events: 1, closed: { quality: 'exact', value: 0 } });
  });

  it('names exactly the schema reads of a run cancelled mid-run', async () => {
    let release: () => void = () => undefined;
    const rig = await packRig(pack, {}, new Promise<void>((resolve) => (release = resolve)));
    const before = rig.app.executor.calls.length;
    const runId = await rig.begin();
    await vi.waitFor(() => expect(rig.gateCalls.length).toBeGreaterThan(0));
    const cancelled = await rig.app.app.inject({ method: 'POST', url: `${rig.url}/${runId}/cancel`, headers: { 'content-type': 'application/json' }, payload: {} });
    expect(cancelled.statusCode).toBe(200);
    release();
    expect((await rig.ended(runId)).state).toBe('cancelled');
    const figures = figuresOf(rig, runId, before);
    expect(figures.closed).toEqual({ quality: 'exact', value: figures.events });
    expect(figures.events).toBe(1);
    await rig.stop();
  });

  it('names exactly the schema reads of a run that ended at its reads limit', async () => {
    const rig = await packRig(pack, { NEBURYX_AGENT_RUN_READS: '3' });
    const before = rig.app.executor.calls.length;
    const runId = await rig.begin();
    await rig.ended(runId);
    const figures = figuresOf(rig, runId, before);
    expect(figures.closed).toEqual({ quality: 'exact', value: figures.events });
    expect(figures.events).toBe(1);
    await rig.stop();
  });
});
