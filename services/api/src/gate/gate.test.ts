import { DEFAULT_BUDGETS } from './budgets.js';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../errors.js';
import type { AuditEvent, AuditSink, PolicyProvider } from '../seams/seams.js';
import {
  fakeClock,
  gateRequest,
  harness,
  LOCAL_PRINCIPAL,
  rowsOf,
  SOURCE_A,
  testTemplate,
  TestExecutor,
  testCatalog,
  type HarnessOptions,
  TEST_REFERENCE_KEYS,
} from '../testing/gate.js';
import type { GateStage } from './types.js';

function recordingAudit(): AuditSink & { readonly events: AuditEvent[] } {
  const events: AuditEvent[] = [];
  return { events, record: (event) => Promise.resolve(void events.push(event)) };
}

const denyingPolicy: PolicyProvider = { authorizeSource: () => Promise.resolve({ allowed: false, reason: 'no grant' }) };

function expectedEvent(action: string, result: AuditEvent['result'], detail?: AuditEvent['detail']): AuditEvent {
  return { actorId: LOCAL_PRINCIPAL.id, actorRole: LOCAL_PRINCIPAL.role, action, result, sourceId: SOURCE_A, traceId: 'tr-test', ...(detail === undefined ? {} : { detail }) };
}

interface FailureCase {
  readonly name: string;
  readonly options: (audit: AuditSink) => HarnessOptions;
  readonly request?: Parameters<typeof gateRequest>[0];
  readonly code: string;
  readonly result: AuditEvent['result'];
  readonly action: string;
  readonly reached: readonly GateStage[];
  readonly detail?: AuditEvent['detail'];
}

const failures: readonly FailureCase[] = [
  {
    name: 'resolve context (a budgets function that throws)',
    options: (audit) => ({
      seams: { audit },
      budgetsFor: () => {
        throw new Error('no budgets');
      },
    }),
    code: 'INTERNAL_ERROR',
    result: 'failed',
    action: 'gate.read',
    reached: ['resolve'],
  },
  {
    name: 'validate (an unknown template)',
    options: (audit) => ({ seams: { audit } }),
    request: { templateId: 'no-such-template' },
    code: 'INVALID_REQUEST',
    result: 'refused',
    action: 'gate.read',
    reached: ['resolve', 'validate'],
  },
  {
    name: 'authorize (a policy that denies)',
    options: (audit) => ({ seams: { audit, policy: denyingPolicy } }),
    code: 'ACCESS_DENIED',
    result: 'denied',
    action: 'test.read',
    reached: ['resolve', 'validate', 'authorize'],
  },
  {
    name: 'execute (an executor that times out)',
    options: (audit) => ({ seams: { audit }, executor: new TestExecutor(() => Promise.resolve({ status: 'timeout' })) }),
    code: 'QUERY_TIMEOUT',
    result: 'failed',
    detail: { reason: 'timeout' },
    action: 'test.read',
    reached: ['resolve', 'validate', 'authorize', 'execute'],
  },
  {
    name: 'normalize (a normalizer that throws)',
    options: (audit) => ({
      seams: { audit },
      catalog: testCatalog([
        testTemplate({
          normalize: () => {
            throw new Error('bad row');
          },
        }),
      ]),
    }),
    code: 'INTERNAL_ERROR',
    result: 'failed',
    action: 'test.read',
    reached: ['resolve', 'validate', 'authorize', 'execute', 'normalize'],
  },
  {
    name: 'redact (a redactor that throws)',
    options: (audit) => ({
      seams: { audit },
      redact: () => {
        throw new Error('cannot mask');
      },
    }),
    code: 'INTERNAL_ERROR',
    result: 'failed',
    action: 'test.read',
    reached: ['resolve', 'validate', 'authorize', 'execute', 'normalize', 'redact'],
  },
];

describe('a failure at any stage', () => {
  it.each(failures)('at $name gives the normalized error and still reaches audit', async (failure) => {
    const audit = recordingAudit();
    const { gate, observer } = harness(failure.options(audit));
    const outcome = await gate.run(gateRequest(failure.request)).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(outcome).toBeInstanceOf(AppError);
    expect(outcome).toMatchObject({ code: failure.code });
    expect(observer.events.map((event) => event.stage)).toEqual([...failure.reached, 'audit']);
    expect(observer.events.filter((event) => event.outcome === 'failed').map((event) => event.stage)).toEqual([failure.reached.at(-1)]);
    expect(audit.events).toEqual([expectedEvent(failure.action, failure.result, failure.detail)]);
  });
});

describe('an audit event that cannot be stored', () => {
  const rejecting = (): AuditSink & { calls: number; readonly events: AuditEvent[] } => {
    const events: AuditEvent[] = [];
    const sink = { calls: 0, events, record: (event: AuditEvent) => (sink.calls++, events.push(event), Promise.reject(new Error('audit store down CANARY-ROW-TEXT'))) };
    return sink;
  };

  it('refuses a successful read with AUDIT_UNAVAILABLE, returns no page, is tried once and logs without event data', async () => {
    const sink = rejecting();
    const { gate, observer, logs } = harness({ seams: { audit: recordingAudit(), readAudit: sink } });
    const outcome = await gate.run(gateRequest()).then(
      (page) => page,
      (error: unknown) => error,
    );
    expect(outcome).toBeInstanceOf(AppError);
    expect(outcome).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(sink.calls).toBe(1);
    expect(observer.events.at(-1)).toEqual({ stage: 'audit', outcome: 'failed' });
    expect(logs).toEqual([{ fields: { event: 'gate.audit_failed', action: 'test.read', traceId: 'tr-test' }, message: expect.any(String) }]);
    expect(JSON.stringify([logs, outcome])).not.toContain('CANARY-ROW-TEXT');
  });

  it('keeps the original error of a read that failed at an earlier stage, and is tried once', async () => {
    const sink = rejecting();
    const { gate } = harness({ seams: { audit: recordingAudit(), readAudit: sink, policy: denyingPolicy } });
    await expect(gate.run(gateRequest())).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(sink.calls).toBe(1);
    expect(sink.events.map((event) => event.result)).toEqual(['denied']);
  });

  it('answers AUDIT_UNAVAILABLE for a read that answers NOT_FOUND and whose event cannot be stored, as for one that succeeded', async () => {
    const sink = rejecting();
    const { gate } = harness({
      seams: { audit: recordingAudit(), readAudit: sink },
      redact: () => {
        throw new AppError('NOT_FOUND');
      },
    });
    await expect(gate.run(gateRequest())).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(sink.events.map((event) => event.result)).toEqual(['refused']);
  });

  it('holds the page until the event is stored: nothing is returned while the write is held, and the page is the normal one after it', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { gate } = harness({ seams: { audit: recordingAudit(), readAudit: { record: () => held } } });
    let returned = false;
    const pending = gate.run(gateRequest()).then((page) => ((returned = true), page));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(returned).toBe(false);
    release();
    expect((await pending).items).toHaveLength(10);
  });

  it('refuses a partial page the same way, and returns none of its items, counts, warnings or cursor', async () => {
    const sink = rejecting();
    const { gate } = harness({ seams: { audit: recordingAudit(), readAudit: sink }, executor: new TestExecutor(() => Promise.resolve(rowsOf(11))) });
    const outcome = await gate.run(gateRequest({ limit: 10 })).then(
      (page) => page,
      (error: unknown) => error,
    );
    expect(outcome).toBeInstanceOf(AppError);
    expect(JSON.stringify(outcome)).not.toMatch(/item 1|cursor|hasMore/);
  });

  it('never writes the event to the queued member of the seams', async () => {
    const queued = recordingAudit();
    const { gate } = harness({ seams: { audit: queued, readAudit: recordingAudit() } });
    await gate.run(gateRequest());
    expect(queued.events).toEqual([]);
  });

  it('refuses the file query whose request cannot be built, with its own error, and audits that failure', async () => {
    const sink = recordingAudit();
    const { gate } = harness({
      seams: { audit: recordingAudit(), readAudit: sink },
      budgetsFor: () => {
        throw new Error('no budgets');
      },
    });
    await expect(gate.fileQuery({ traceId: 'tr-fq', principal: LOCAL_PRINCIPAL, sourceId: SOURCE_A, intent: 'who', values: {} })).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(sink.events.map((event) => [event.traceId, event.result])).toEqual([['tr-fq', 'failed']]);
  });

  it('keeps the error of a file query whose request cannot be built when that failure cannot be stored either', async () => {
    const { gate } = harness({
      seams: { audit: recordingAudit(), readAudit: rejecting() },
      budgetsFor: () => {
        throw new Error('no budgets');
      },
    });
    await expect(gate.fileQuery({ traceId: 'tr-fq', principal: LOCAL_PRINCIPAL, sourceId: SOURCE_A, intent: 'who', values: {} })).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});

describe('a request that succeeds', () => {
  it('passes the seven stages in order and returns the normalized and redacted items', async () => {
    const audit = recordingAudit();
    const { gate, observer, executor } = harness({
      seams: { audit },
      executor: new TestExecutor(() => Promise.resolve(rowsOf(2))),
      redact: (items) => items.map((item) => ({ title: String(item['title']).toUpperCase() })),
    });
    const page = await gate.run(gateRequest());
    expect(observer.events).toEqual(
      (['resolve', 'validate', 'authorize', 'execute', 'normalize', 'redact', 'audit'] as const).map((stage) => ({ stage, outcome: 'ok' })),
    );
    expect(page).toEqual({ items: [{ title: 'ITEM 1' }, { title: 'ITEM 2' }], hasMore: false });
    expect(executor.calls).toHaveLength(1);
  });

  it('records one audit event with the actor, action, source, trace ID and result, and no parameter value', async () => {
    const audit = recordingAudit();
    const { gate } = harness({ seams: { audit } });
    await gate.run(gateRequest({ params: { key: 'UNIQUE-PARAMETER-VALUE-8841' } }));
    expect(audit.events).toEqual([expectedEvent('test.read', 'success')]);
    expect(JSON.stringify(audit.events)).not.toContain('UNIQUE-PARAMETER-VALUE-8841');
  });

  it('computes the request deadline from the clock and the request timeout', async () => {
    const clock = fakeClock(5000);
    const { gate, executor } = harness({ clock: clock.now });
    await gate.run(gateRequest());
    expect(executor.calls[0]?.deadlineAt).toBe(5000 + 10_000);
  });
});

describe('the context a template is normalized with', () => {
  const model = { entitiesByLabel: new Map(), entitiesByType: new Map(), relationships: [], derived: [] };

  it('holds the source of the request, whether the page was cut, the model of that source and its value bound', async () => {
    const seen: unknown[] = [];
    const template = testTemplate({
      cutMeans: 'duplicate',
      normalize: (rows, _plan, context) => {
        seen.push(context);
        return rows.map((row) => ({ title: String(row['title']) }));
      },
    });
    const { gate } = harness({ catalog: testCatalog([template]), modelFor: () => model, executor: new TestExecutor(() => Promise.resolve(rowsOf(3))) });
    await gate.run(gateRequest({ limit: 2 }));
    await gate.run(gateRequest({ limit: 5 }));
    expect(seen).toEqual([
      { sourceId: SOURCE_A, hasMore: true, model, limit: 2, countCap: 500, params: { key: 'k1' }, references: TEST_REFERENCE_KEYS, suppliedIds: new Set(), maxValueBytes: DEFAULT_BUDGETS.maxValueBytes },
      { sourceId: SOURCE_A, hasMore: false, model, limit: 5, countCap: 500, params: { key: 'k1' }, references: TEST_REFERENCE_KEYS, suppliedIds: new Set(), maxValueBytes: DEFAULT_BUDGETS.maxValueBytes },
    ]);
  });

  it('is built for the source of the request, so that another source gets its own model', async () => {
    const asked: string[] = [];
    const { gate } = harness({ modelFor: (sourceId) => (asked.push(sourceId), model) });
    await gate.run(gateRequest());
    expect(asked).toEqual([SOURCE_A]);
  });
});


describe('a read of a template that is not paged', () => {
  const rig = (overrides: Parameters<typeof testTemplate>[0], rows: number) => {
    const audit = recordingAudit();
    const normalized: number[] = [];
    const template = testTemplate({ ...overrides, normalize: (found) => (normalized.push(found.length), found.map((row) => ({ title: String(row['title']) }))) });
    const parts = harness({ catalog: testCatalog([template]), seams: { audit }, executor: new TestExecutor(() => Promise.resolve(rowsOf(rows))) });
    return { ...parts, audit, normalized };
  };

  it.each([
    ['declares nothing', {}],
    ["declares rows: 'one'", { rows: 'one' as const }],
  ])('that %s and returns more rows than its limit is INTERNAL_ERROR tagged read-cut, audited as failed, with no row normalized or returned', async (_name, overrides) => {
    const { gate, audit, normalized, observer, logs } = rig(overrides, 2);
    const failure = await gate.run(gateRequest({ limit: 1 })).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AppError);
    expect(failure).toMatchObject({ code: 'INTERNAL_ERROR', reason: 'read-cut' });
    expect(normalized).toEqual([]);
    expect(audit.events).toEqual([expectedEvent('test.read', 'failed')]);
    expect(observer.events).toContainEqual({ stage: 'execute', outcome: 'failed' });
    expect(observer.events.map((event) => event.stage)).not.toContain('normalize');
    expect(logs).toEqual([{ fields: { event: 'gate.read_cut', templateId: 'test-read' }, message: expect.any(String) }]);
  });

  it('that declares no cut meaning and returns no more than its limit is answered', async () => {
    const { gate, audit } = rig({ rows: 'one' }, 1);
    expect(await gate.run(gateRequest({ limit: 1 }))).toEqual({ items: [{ title: 'item 1' }], hasMore: false });
    expect(audit.events).toEqual([expectedEvent('test.read', 'success')]);
  });

  it.each([['duplicate' as const], ['lowerBound' as const]])("that declares cutMeans: '%s' and returns more rows than its limit is answered with its page and no cursor, and the template is told the read was cut", async (cutMeans) => {
    const { gate, normalized } = rig({ cutMeans }, 2);
    expect(await gate.run(gateRequest({ limit: 1 }))).toEqual({ items: [{ title: 'item 1' }], hasMore: true });
    expect(normalized).toEqual([1]);
  });
});
