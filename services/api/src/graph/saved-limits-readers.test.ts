import { rmSync } from 'node:fs';
import type { AdminLimitKey, SavedLimits, SourceLimitsStore } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { AppError } from '../errors.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { createSourceAccess } from '../investigations/source-access.js';
import { createLogger } from '../logger.js';
import { createSavedLimitsReader } from '../mapping/limits-in-force.js';
import { createPatternPreviewService } from '../patterns/preview-service.js';
import { createPatternRunService } from '../patterns/run-service.js';
import { createPatternValidateService } from '../patterns/validate-service.js';
import { communitySeams } from '../seams/community-seams.js';
import { createUsabilityRecord } from '../source-test/usability.js';
import { memoryStoreWith } from '../testing/app-store.js';
import { mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { LOCAL_PRINCIPAL, TestExecutor } from '../testing/gate.js';
import { oneStepRow, patternMappingOf } from '../testing/pattern-fixtures.js';
import { withOnlineIndexes } from '../testing/search-fixtures.js';
import { PROVED, sessionGuard } from '../testing/session-guard.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { defaultTemplateProbes } from './template-probes.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const mapping = patternMappingOf();
const [source] = mapping.sources;
if (source === undefined) throw new Error('the mapping has no source');
const { budgets } = source;

const step = { relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'maker' };
const definition = (steps = 1) => ({ anchorType: 'maker', steps: Array.from({ length: steps }, () => step) });

const saved = (values: Partial<Record<AdminLimitKey, number>> = {}): SavedLimits => ({
  version: 1,
  values: {
    maxPage: budgets.maxPage, maxHops: budgets.maxHops, timeoutMs: budgets.timeoutMs, pathResultsCap: budgets.pathResultsCap,
    userConcurrency: budgets.userConcurrency, sourceConcurrency: budgets.sourceConcurrency, queueWaitMs: budgets.queueWaitMs, heavyOpThreshold: budgets.heavyOpThreshold,
    ...values,
  },
});

interface Row { current?: SavedLimits | 'fails' }

const storeOf = (row: Row, sourceId = source.id): SourceLimitsStore => ({
  current: async () => {
    if (row.current === 'fails') throw new Error('database down');
    return new Map(row.current === undefined ? [] : [[sourceId, row.current]]);
  },
  versions: async () => [],
  save: async () => ({ outcome: 'stale' }),
});

/** The services and the gate over one store of saved limits, and a probe that counts `matches`. */
function services(row: Row, matches = 0) {
  const executor = new TestExecutor(withOnlineIndexes(source, (call: ExecuteCall): Promise<ExecuteOutcome> => Promise.resolve({ status: 'rows', rows: call.templateId === 'pattern' ? [oneStepRow('W-1', 'W-2')] : [] })));
  const savedLimits = createSavedLimitsReader(() => storeOf(row), () => undefined);
  const parts = testSourceGate(mapping, { executor, savedLimits });
  const seams = communitySeams();
  const access = createSourceAccess({ durableAudit: seams.audit, mapping, seams, logger: { warn: () => undefined }, savedLimits });
  const probes = new Map([...defaultTemplateProbes()].map(([id, probe]) => [id, { ...probe, read: () => ({ anchorFound: true, usable: true, matches, bounded: false, notices: [] }) }]));
  const runs = createPatternRunService({ gate: parts.gate, access, probes });
  const call = { traceId: 'tr-limits', principal: LOCAL_PRINCIPAL, sourceId: source.id, mask: false };
  return {
    access,
    executor,
    run: (steps = 1, over: { limit?: number } = {}) => runs.run({ ...call, definition: definition(steps), anchor: { entityType: 'maker', stableId: 'W-1' }, ...over }),
    validate: (steps = 1) => createPatternValidateService({ access }).validate({ ...call, definition: definition(steps) }),
    preview: () => createPatternPreviewService({ access }).preview({ ...call, definition: definition() }),
  };
}

const codeOf = async (work: Promise<unknown>): Promise<string | undefined> => {
  try {
    await work;
    return undefined;
  } catch (error) {
    return error instanceof AppError ? error.code : String(error);
  }
};

describe('the other readers of a limit under saved limits', () => {
  it('report a pattern beyond a lowered hop limit with the problem code of the limit, and refuse its run', async () => {
    const row: Row = {};
    const { validate, run, executor } = services(row);
    expect(await validate(2)).toEqual({ status: 'ok' });
    row.current = saved({ maxHops: 1 });
    expect(await validate(2)).toMatchObject({ problems: [{ code: 'too-many-hops' }] });
    expect(await codeOf(run(2))).toBe('QUERY_BUDGET_EXCEEDED');
    expect(executor.calls.filter((call) => call.templateId === 'pattern')).toHaveLength(0);
  });

  it('refuse a page above a lowered page rather than widen it, and take the lowered page as the default', async () => {
    const { run, executor } = services({ current: saved({ maxPage: 5 }) });
    expect(await codeOf(run(1, { limit: 6 }))).toBe('QUERY_BUDGET_EXCEEDED');
    await run();
    expect(executor.calls.filter((call) => call.templateId === 'pattern').at(-1)?.parameters['limit']).toBeLessThanOrEqual(5);
  });

  it('stop a run above the saved threshold and state it', async () => {
    const row: Row = {};
    const { run } = services(row, 20);
    expect(await run()).toMatchObject({ status: 'ok' });
    row.current = saved({ heavyOpThreshold: 10 });
    expect(await run()).toMatchObject({ status: 'heavy', threshold: 10, estimate: { value: 10, quality: 'lowerBound' } });
  });

  it('leave validity, the preview and the counts of the source byte-identical after a threshold-only edit', async () => {
    const row: Row = {};
    const under = services(row, 0);
    const before = JSON.stringify([await under.validate(), await under.preview(), await under.run()]);
    row.current = saved({ heavyOpThreshold: 1 });
    expect(JSON.stringify([await under.validate(), await under.preview(), await under.run()])).toBe(before);
  });

  it('see the file’s values when the saved ones cannot be read, and every gate read is refused', async () => {
    const { access, run, executor } = services({ current: 'fails' });
    const seen = await access.requireView({ traceId: 'tr-limits', principal: LOCAL_PRINCIPAL, sourceId: source.id });
    expect(seen.limitsUnread).toBe(true);
    expect(seen.view.source.budgets).toEqual(budgets);
    expect(await codeOf(run())).toBe('INTERNAL_ERROR');
    expect(executor.calls).toHaveLength(0);
  });
});

const people = mappingOf(sourceWith('alpha'));
const [one] = people.sources;
if (one === undefined) throw new Error('the mapping has no source');

describe('the application under saved limits', () => {
  async function started(row: Row) {
    const executor = new TestExecutor(withOnlineIndexes(one, () => Promise.resolve({ status: 'rows' as const, rows: [{ c0: 1, c1: 2, c2: 3 }] })));
    const savedLimits = createSavedLimitsReader(() => storeOf(row, 'alpha'), () => undefined);
    const parts = testSourceGate(people, { executor, savedLimits });
    const guard = sessionGuard();
    const app = await buildApp({
      ...guard,
      identity: { ...guard.identity, sourceLimits: () => storeOf(row, 'alpha') },
      webRoot,
      logger: createLogger({ write: () => undefined }),
      store: memoryStoreWith({ sources: [{ id: 'alpha', alias: 'Demo', synthetic: true, state: 'connected', stateReason: null, lastTestAt: null }] }),
      mapping: people,
      gate: parts.gate,
      degreeVerdicts: createUsabilityRecord(),
    });
    const headers = { ...PROVED, host: 'localhost:80', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' };
    const sources = () => app.inject({ method: 'GET', url: '/v1/sources', headers });
    const degree = () => app.inject({ method: 'POST', url: '/v1/graph/preview-expansion', headers, payload: { sourceId: 'alpha', ref: { entityType: 'person', stableId: 'P-1' }, mask: false } });
    return { app, executor, sources, degree };
  }

  it('states the saved timeout and hops in the source list', async () => {
    const { app, sources } = await started({ current: saved({ timeoutMs: 2000, maxHops: 1 }) });
    expect((await sources()).json()).toMatchObject({ items: [{ timeoutMs: 2000, maxHops: 1 }] });
    await app.close();
  });

  it('states no timeout or hops in the source list when the saved ones cannot be read', async () => {
    const { app, sources } = await started({ current: 'fails' });
    const [item] = (await sources()).json<{ items: Record<string, unknown>[] }>().items;
    expect(item).toMatchObject({ id: 'alpha' });
    expect(Object.keys(item ?? {})).not.toContain('timeoutMs');
    expect(Object.keys(item ?? {})).not.toContain('maxHops');
    await app.close();
  });

  it('serves no degree preview that states an old threshold or page size', async () => {
    const row: Row = {};
    const { app, degree, executor } = await started(row);
    const first = await degree();
    expect(first.statusCode, first.body).toBe(200);
    const reads = executor.calls.length;
    await degree();
    expect(executor.calls).toHaveLength(reads);
    row.current = saved({ heavyOpThreshold: 7, maxPage: 5 });
    expect((await degree()).json()).toMatchObject({ heavyOpThreshold: 7, pageSize: 5 });
    expect(executor.calls.length).toBeGreaterThan(reads);
    await app.close();
  });
});
