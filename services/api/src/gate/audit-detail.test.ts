import { auditDetailSchema, type GraphNode } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors.js';
import type { AuditEvent, Coordinator } from '../seams/seams.js';
import { gateRequest, harness, LOCAL_PRINCIPAL, SOURCE_A, testCatalog, testTemplate, TestExecutor } from '../testing/gate.js';
import { DEFAULT_BUDGETS } from './budgets.js';
import type { ExecuteOutcome } from './executor.js';
import { noDrops } from './normalize/drops.js';

async function auditOf(answer: ExecuteOutcome, coordinator?: Coordinator, signal?: AbortSignal): Promise<readonly AuditEvent[]> {
  const events: AuditEvent[] = [];
  const parts = harness({
    executor: new TestExecutor(() => Promise.resolve(answer)),
    seams: { audit: { record: (event) => (events.push(event), Promise.resolve()) }, readAudit: { record: (event) => (events.push(event), Promise.resolve()) }, ...(coordinator === undefined ? {} : { coordinator }) },
  });
  await parts.gate.run(gateRequest(signal === undefined ? {} : { signal })).catch(() => undefined);
  return events;
}

describe('the event of a cancelled read, over a writer that refuses a caller that has gone', () => {
  it('is still written: the event of a read that failed carries no signal', async () => {
    const stored: AuditEvent[] = [];
    const controller = new AbortController();
    const readAudit = { record: (event: AuditEvent, options?: { readonly signal?: AbortSignal }) => (options?.signal?.aborted === true ? Promise.reject(new Error('the caller has gone')) : (stored.push(event), Promise.resolve())) };
    const parts = harness({ executor: new TestExecutor(() => Promise.resolve({ status: 'cancelled' as const })), seams: { audit: { record: () => Promise.resolve() }, readAudit } });
    controller.abort();
    await parts.gate.run(gateRequest({ signal: controller.signal })).catch(() => undefined);
    expect(stored).toMatchObject([{ result: 'failed', detail: { reason: 'cancelled' } }]);
  });
});

describe('the audit event of a read that ends in a timeout', () => {
  it('is failed, with the reason timeout', async () => {
    const [event, ...rest] = await auditOf({ status: 'timeout' });
    expect(rest).toEqual([]);
    expect(event).toMatchObject({ result: 'failed', detail: { reason: 'timeout' } });
  });

  it('holds no address, query or value', async () => {
    const [event] = await auditOf({ status: 'timeout' });
    expect(Object.keys(event ?? {}).sort()).toEqual(['action', 'actorId', 'actorRole', 'detail', 'result', 'sourceId', 'traceId']);
    expect(event?.detail).toEqual({ reason: 'timeout' });
  });

  it('is still cancelled when the person cancelled, and has no detail for other failures', async () => {
    const controller = new AbortController();
    const [cancelled] = await auditOf({ status: 'cancelled' }, undefined, controller.signal);
    expect(cancelled).toMatchObject({ result: 'failed', detail: { reason: 'cancelled' } });
    const [unreachable] = await auditOf({ status: 'unavailable', reason: 'unreachable' });
    expect(unreachable?.detail).toBeUndefined();
    const refusing: Coordinator = { acquireRead: () => Promise.resolve({ status: 'unavailable', reason: 'repeated-timeouts', retryAfterMs: 1000 }) };
    const [refused] = await auditOf({ status: 'timeout' }, refusing);
    expect(refused).toMatchObject({ result: 'failed' });
    expect(refused?.detail).toBeUndefined();
    const busy: Coordinator = { acquireRead: () => Promise.resolve({ status: 'busy' }) };
    expect((await auditOf({ status: 'timeout' }, busy))[0]?.detail).toBeUndefined();
  });
});

describe('the audit event of a read that cut values at the bound', () => {
  const LIMIT = 32;
  const LONG = `secret-${'v'.repeat(LIMIT * 2)}`;
  const nodeWith = (values: number): GraphNode => ({
    ref: { sourceId: SOURCE_A, entityType: 'widget', stableId: 'W-1' },
    display: { title: 'Widget', type: 'widget' },
    properties: Array.from({ length: values }, (_unused, index) => ({ key: `note${index}`, value: LONG, dataClass: 'text' as const, masked: false })),
    qualityFlags: [],
    provenanceRefs: [],
    authorization: { canInspect: true, canExport: true },
  });
  /** A template whose page holds a node with as many values over the limit as the row asks for. */
  const cutting = (overrides: Parameters<typeof testTemplate>[0] = {}) =>
    testTemplate({ normalize: (rows) => [{ nodes: [nodeWith(Number(rows[0]?.['cut'] ?? 0))], unreferenced: [], edges: [], dropped: noDrops(), warnings: [] }], ...overrides });
  const rows = (cut: number): ExecuteOutcome => ({ status: 'rows', rows: [{ cut }] });

  function rig(answers: readonly ExecuteOutcome[], options: { readonly template?: ReturnType<typeof cutting>; readonly refuse?: (event: AuditEvent) => boolean } = {}) {
    const events: AuditEvent[] = [];
    let call = 0;
    const record = (event: AuditEvent) => (options.refuse?.(event) === true ? Promise.reject(new Error(`refused ${JSON.stringify(event)}`)) : (events.push(event), Promise.resolve()));
    const parts = harness({
      catalog: testCatalog([options.template ?? cutting()]),
      executor: new TestExecutor(() => Promise.resolve(answers[Math.min((call += 1) - 1, answers.length - 1)] ?? rows(0))),
      budgetsFor: () => ({ ...DEFAULT_BUDGETS, maxValueBytes: LIMIT }),
      seams: { audit: { record }, readAudit: { record } },
    });
    return { ...parts, events, lines: () => parts.logs.map((log) => JSON.stringify(log)) };
  }

  it('says how many values it cut and the limit, and nothing of the values', async () => {
    const { gate, events, lines } = rig([rows(2)]);
    const page = await gate.run(gateRequest());
    expect(JSON.stringify(page.items)).toContain(`"truncated":{"limit":${LIMIT}}`);
    expect(events).toHaveLength(1);
    expect(events[0]?.detail).toEqual({ cut: { values: 2, limit: LIMIT } });
    expect(JSON.stringify(events)).not.toContain('secret');
    expect(JSON.stringify(events)).not.toContain('note0');
    expect(lines().join('\n')).not.toContain('secret');
  });

  it('writes the same event as before, byte for byte, for a read that cut nothing', async () => {
    const { gate, events } = rig([rows(0)]);
    await gate.run(gateRequest());
    expect(JSON.stringify(events)).toBe(JSON.stringify([{ actorId: LOCAL_PRINCIPAL.id, actorRole: LOCAL_PRINCIPAL.role, action: 'test.read', result: 'success', sourceId: SOURCE_A, traceId: gateRequest().traceId }]));
  });

  it('is refused with AUDIT_UNAVAILABLE when its event cannot be stored, and returns no result, no cut value and no label; a read that cut nothing over the same writer is served', async () => {
    const refuse = (event: AuditEvent): boolean => event.detail !== undefined && 'cut' in event.detail;
    const failing = rig([rows(1)], { refuse });
    const error: unknown = await failing.gate.run(gateRequest()).then(
      (page) => page,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(JSON.stringify(error)).not.toContain('secret');
    expect(JSON.stringify(error)).not.toContain('truncated');
    expect(failing.lines().join('\n')).not.toContain('secret');
    const served = rig([rows(0)], { refuse });
    await expect(served.gate.run(gateRequest())).resolves.toMatchObject({ items: [expect.anything()] });
    expect(served.events).toHaveLength(1);
  });

  it('claims no cut for a read of several pages that failed after a page that cut, or that was cancelled', async () => {
    for (const ending of [{ status: 'unavailable', reason: 'unreachable' }, { status: 'cancelled' }, { status: 'timeout' }] as const) {
      const { gate, events } = rig([rows(2), ending]);
      await expect(gate.runMany([gateRequest(), gateRequest()])).rejects.toBeDefined();
      expect(events, ending.status).toHaveLength(1);
      expect(events[0]?.result).toBe('failed');
      expect(JSON.stringify(events[0]?.detail ?? {})).not.toContain('cut');
    }
  });

  it('writes one event with the sum over the pages of a read of several pages', async () => {
    const { gate, events } = rig([rows(2), rows(3)]);
    await gate.runMany([gateRequest(), gateRequest()]);
    expect(events).toHaveLength(1);
    expect(events[0]?.detail).toEqual({ cut: { values: 5, limit: LIMIT } });
  });

  it('records the cut of a partial read: the values of the rows it returned', async () => {
    const { gate, events } = rig([{ status: 'timeout', rows: [{ cut: 2 }] }], { template: cutting({ partialOnTimeout: true }) });
    const page = await gate.run(gateRequest());
    expect(page.partial).toBe(true);
    expect(events[0]).toMatchObject({ result: 'partial', detail: { cut: { values: 2, limit: LIMIT } } });
  });

  it('parses in the strict shape every sink uses, and the shape refuses an unknown key and a value', () => {
    expect(auditDetailSchema.safeParse({ cut: { values: 2, limit: LIMIT } }).success).toBe(true);
    expect(auditDetailSchema.safeParse({ cut: { values: 2, limit: LIMIT, key: 'note0' } }).success).toBe(false);
    expect(auditDetailSchema.safeParse({ cut: { values: 'secret', limit: LIMIT } }).success).toBe(false);
    expect(auditDetailSchema.safeParse({ cut: { values: 0, limit: LIMIT } }).success).toBe(false);
    expect(auditDetailSchema.safeParse({ cut: { values: 2, limit: LIMIT }, reason: 'timeout' }).success).toBe(false);
  });
});
