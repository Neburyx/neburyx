import { describe, expect, it, vi } from 'vitest';
import { RequestCancelled } from '../errors.js';
import type { AuditEvent, PolicyProvider } from '../seams/seams.js';
import { createTemplateCatalog } from './catalog.js';
import type { ExecuteCall, ExecuteOutcome } from './executor.js';
import { createSchemaReadReuse, SCHEMA_READ_ENTRIES, SCHEMA_READ_REUSE_MS } from './schema-read-reuse.js';
import { SCHEMA_INDEXES_ID, schemaIndexesTemplate } from './templates/schema-indexes.js';
import { EMPTY_ALLOWLIST, fakeClock, gateRequest, harness, rowsOf, SOURCE_B, testCatalog, TestExecutor, testTemplate } from '../testing/gate.js';
import { versionedPolicy } from '../testing/versioned-policy.js';

const SCHEMA_ACTION = 'source.schema_indexes';
const schemaTemplate = createTemplateCatalog({ templates: [schemaIndexesTemplate] }).find(SCHEMA_INDEXES_ID);
if (schemaTemplate === undefined) throw new Error('the catalog holds the schema template');
const catalog = testCatalog([schemaTemplate, testTemplate({ indexNeeds: () => [{ entityType: 'item', property: 'key', accepts: 'any' }] })]);
const allowlist = { ...EMPTY_ALLOWLIST, entityLabels: new Map([['item', 'Item']]), properties: new Set(['key']) };
const indexAnswer = (state: 'ONLINE' | 'gone'): ExecuteOutcome => ({
  status: 'rows',
  rows: [{ indexes: state === 'gone' ? [] : [{ type: 'RANGE', entityType: 'NODE', name: 'Item', property: 'key', single: true, state, constrained: false }], truncated: false }],
});
const ONLINE = indexAnswer('ONLINE');

interface Held {
  readonly promise: Promise<void>;
  release(): void;
}
function held(): Held {
  let release = (): void => undefined;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

/** A gate over one item template that needs an index, with the schema read answered by `schema` and every event kept unless `refuse` says to fail it. */
function rig(
  options: {
    readonly schema?: (call: ExecuteCall) => Promise<ExecuteOutcome>;
    readonly refuse?: (event: AuditEvent) => boolean;
    readonly hold?: (event: AuditEvent) => Promise<void> | undefined;
    readonly clock?: () => number;
    readonly policy?: PolicyProvider;
  } = {},
) {
  const events: AuditEvent[] = [];
  const executor = new TestExecutor((call) => (call.templateId === SCHEMA_INDEXES_ID ? (options.schema ?? (() => Promise.resolve(ONLINE)))(call) : Promise.resolve(rowsOf(1))));
  const readAudit = {
    record: async (event: AuditEvent): Promise<void> => {
      await options.hold?.(event);
      if (options.refuse?.(event) === true) throw new Error('the audit store is down');
      events.push(event);
    },
  };
  const parts = harness({
    catalog,
    executor,
    allowlistFor: () => allowlist,
    seams: { readAudit, ...(options.policy === undefined ? {} : { policy: options.policy }) },
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
  return {
    ...parts,
    events,
    schemaReads: () => executor.calls.filter((call) => call.templateId === SCHEMA_INDEXES_ID).length,
    dataReads: () => executor.calls.filter((call) => call.templateId !== SCHEMA_INDEXES_ID).length,
    schemaEvents: () => events.filter((event) => event.action === SCHEMA_ACTION).length,
  };
}

describe('a trace reuses its schema read of a source', () => {
  it('reads the schema once for two data reads of one trace, and both reads run with one schema event', async () => {
    const parts = rig();
    await expect(parts.gate.run(gateRequest())).resolves.toMatchObject({ items: [{ title: 'item 1' }] });
    await expect(parts.gate.run(gateRequest())).resolves.toMatchObject({ items: [{ title: 'item 1' }] });
    expect([parts.schemaReads(), parts.dataReads(), parts.schemaEvents()]).toEqual([1, 2, 1]);
  });

  it('makes one schema read for two reads started together, and both wait on it', async () => {
    const answer = held();
    const parts = rig({ schema: async () => (await answer.promise, ONLINE) });
    const both = Promise.all([parts.gate.run(gateRequest()), parts.gate.run(gateRequest())]);
    await vi.waitFor(() => expect(parts.schemaReads()).toBe(1));
    answer.release();
    await expect(both).resolves.toHaveLength(2);
    expect([parts.schemaReads(), parts.dataReads()]).toEqual([1, 2]);
  });

  it('refuses every read that used a schema read whose event was lost, with no page, and reads the schema again for the next read', async () => {
    let down = true;
    const parts = rig({ refuse: (event) => down && event.action === SCHEMA_ACTION });
    const both = await Promise.allSettled([parts.gate.run(gateRequest()), parts.gate.run(gateRequest())]);
    expect(both.map((each) => (each.status === 'rejected' ? (each.reason as { code?: string }).code : 'page'))).toEqual(['AUDIT_UNAVAILABLE', 'AUDIT_UNAVAILABLE']);
    down = false;
    await expect(parts.gate.run(gateRequest())).resolves.toMatchObject({ items: [{ title: 'item 1' }] });
    expect(parts.schemaReads()).toBe(2);
  });

  it('answers a read that reuses a schema read only once that schema read event is stored', async () => {
    const stored = held();
    const parts = rig({ hold: (event) => (event.action === SCHEMA_ACTION ? stored.promise : undefined) });
    let answered = 0;
    const both = Promise.all([parts.gate.run(gateRequest()), parts.gate.run(gateRequest())].map((read) => read.then((page) => ((answered += 1), page))));
    await vi.waitFor(() => expect(parts.dataReads()).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(answered).toBe(0);
    stored.release();
    await expect(both).resolves.toHaveLength(2);
    expect(parts.schemaReads()).toBe(1);
  });

  it('does not reuse the schema read of another trace, another source, or the same trace and source under another policy version', async () => {
    let version = 1;
    const parts = rig({ policy: versionedPolicy(() => version) });
    await parts.gate.run(gateRequest());
    await parts.gate.run(gateRequest({ traceId: 'tr-other' }));
    await parts.gate.run(gateRequest({ sourceId: SOURCE_B }));
    version = 2;
    await parts.gate.run(gateRequest());
    expect([parts.schemaReads(), parts.schemaEvents()]).toEqual([4, 4]);
  });

  it('serves a request of several pages from the schema read its trace already made', async () => {
    const parts = rig();
    await parts.gate.run(gateRequest());
    await expect(parts.gate.runMany([gateRequest(), gateRequest({ params: { key: 'k2' } })])).resolves.toHaveLength(2);
    expect([parts.schemaReads(), parts.dataReads()]).toEqual([1, 3]);
  });

  it('gives a failed schema read to the reads that waited on it, and reads the schema again for the next read', async () => {
    const answer = held();
    let calls = 0;
    const parts = rig({ schema: async () => ((calls += 1), calls === 1 ? (await answer.promise, { status: 'unavailable', reason: 'unreachable' }) : ONLINE) });
    const both = Promise.allSettled([parts.gate.run(gateRequest()), parts.gate.run(gateRequest())]);
    await vi.waitFor(() => expect(parts.schemaReads()).toBe(1));
    answer.release();
    expect((await both).map((each) => (each.status === 'rejected' ? (each.reason as { code?: string }).code : 'page'))).toEqual(['SOURCE_UNAVAILABLE', 'SOURCE_UNAVAILABLE']);
    expect(parts.dataReads()).toBe(0);
    await expect(parts.gate.run(gateRequest())).resolves.toMatchObject({ items: [{ title: 'item 1' }] });
    expect(parts.schemaReads()).toBe(2);
  });

  it('lets a read that waited on a schema read its caller cancelled read the schema itself, with its own signal, and run', async () => {
    let calls = 0;
    // as the adapter does, the first schema read ends as cancelled when its caller's signal aborts
    const parts = rig({
      schema: async (call) => (
        (calls += 1),
        calls === 1 ? await new Promise<ExecuteOutcome>((resolve) => call.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true })) : ONLINE
      ),
    });
    const leaving = new AbortController();
    const cancelled = parts.gate.run(gateRequest({ signal: leaving.signal }));
    await vi.waitFor(() => expect(parts.schemaReads()).toBe(1));
    const waiting = parts.gate.run(gateRequest());
    leaving.abort();
    await expect(cancelled).rejects.toBeInstanceOf(RequestCancelled);
    await expect(waiting).resolves.toMatchObject({ items: [{ title: 'item 1' }] });
    expect([parts.schemaReads(), parts.dataReads()]).toEqual([2, 1]);
  });

  it('stops a waiting read at once when its own signal aborts, and leaves the schema read it waited on to its caller', async () => {
    const answer = held();
    const parts = rig({ schema: async () => (await answer.promise, ONLINE) });
    const owner = parts.gate.run(gateRequest());
    await vi.waitFor(() => expect(parts.schemaReads()).toBe(1));
    const leaving = new AbortController();
    const waiter = parts.gate.run(gateRequest({ signal: leaving.signal }));
    leaving.abort();
    await expect(waiter).rejects.toBeInstanceOf(RequestCancelled);
    answer.release();
    await expect(owner).resolves.toMatchObject({ items: [{ title: 'item 1' }] });
    expect([parts.schemaReads(), parts.dataReads()]).toEqual([1, 1]);
  });

  it(`keeps at most ${SCHEMA_READ_ENTRIES} schema reads: a new one drops the oldest, and the next oldest is still reused`, async () => {
    const reuse = createSchemaReadReuse(() => 1_000_000);
    const made: string[] = [];
    const read = (traceId: string) => reuse.read({ traceId, sourceId: 's', policyVersion: 'none', view: '' }, undefined, () => (made.push(traceId), Promise.resolve('unverified')), []);
    for (let index = 0; index <= SCHEMA_READ_ENTRIES; index += 1) await read(`t${index}`);
    await read('t1');
    await read('t0');
    expect(made.filter((trace) => trace === 't0' || trace === 't1')).toEqual(['t0', 't1', 't0']);
  });
});

describe('a refused schema read, and the time a schema read is reused', () => {
  const refused = (): Promise<ExecuteOutcome> => Promise.resolve({ status: 'unavailable', reason: 'refused' });

  it('reuses a source refusal to list its indexes with its one event, and the reads that reuse it run', async () => {
    const parts = rig({ schema: refused });
    await parts.gate.run(gateRequest());
    await parts.gate.run(gateRequest());
    expect([parts.schemaReads(), parts.dataReads(), parts.schemaEvents()]).toEqual([1, 2, 1]);
  });

  it('refuses every read that reused a refusal whose event was lost, and reads the schema again for the next read', async () => {
    let down = true;
    const parts = rig({ schema: refused, refuse: (event) => down && event.action === SCHEMA_ACTION });
    const both = await Promise.allSettled([parts.gate.run(gateRequest()), parts.gate.run(gateRequest())]);
    expect(both.map((each) => (each.status === 'rejected' ? (each.reason as { code?: string }).code : 'page'))).toEqual(['AUDIT_UNAVAILABLE', 'AUDIT_UNAVAILABLE']);
    down = false;
    await parts.gate.run(gateRequest());
    expect(parts.schemaReads()).toBe(2);
  });

  it(`sees an index dropped after the schema read once ${SCHEMA_READ_REUSE_MS / 1000} s have passed, and refuses the read before any data statement`, async () => {
    const clock = fakeClock();
    let answer = ONLINE;
    const parts = rig({ clock: clock.now, schema: () => Promise.resolve(answer) });
    await parts.gate.run(gateRequest());
    answer = indexAnswer('gone');
    clock.advance(30_000);
    await expect(parts.gate.run(gateRequest())).resolves.toMatchObject({ items: [{ title: 'item 1' }] });
    expect([parts.schemaReads(), parts.dataReads()]).toEqual([1, 2]);
    clock.advance(SCHEMA_READ_REUSE_MS - 30_000);
    await expect(parts.gate.run(gateRequest())).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE', reason: 'index-unavailable' });
    expect([parts.schemaReads(), parts.dataReads()]).toEqual([2, 2]);
  });
});
