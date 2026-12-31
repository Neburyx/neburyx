import { parseExtensionRefusal, SAVED_PATTERN_TEMPLATE_ID, type AskRun } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { AppError, RequestCancelled } from '../errors.js';
import { parseMapping } from '../mapping/load.js';
import { principalFixture } from '../testing/principal-fixture.js';
import { createAskRunnerFactory, refusalOfError, type AskRunnerServices } from './ask-runner.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { wholeViewsOf } from '../testing/source-access.js';

const SOURCE = 'demo';
const mapping = parseMapping(fileOf(baseSource({ id: SOURCE, derived: [{ id: 'rule_one', from: 'node_a', to: 'node_a', via: ['LINKS', 'node_b', 'LINKS'], rule_version: 3 }] })), 'neburyx.yaml');
const REF = { entityType: 'node_a', stableId: 'a-1' };
const signal = new AbortController().signal;

/** Services that record how they were called and answer a marked result, so what the runner passes and what it returns can be read. */
function rig(overrides: Partial<Record<keyof Omit<AskRunnerServices, 'mapping' | 'views'> | 'more', unknown>> = {}, confirmPerson?: () => Promise<void>) {
  const calls: { service: string; request: Record<string, unknown> }[] = [];
  const answering = (service: string, answer: unknown) =>
    vi.fn(async (request: Record<string, unknown>) => {
      calls.push({ service, request });
      return answer;
    });
  // asserted, because these stubs answer only what the runner calls here; the whole set of services needs a built application
  const services = {
    templateRuns: { run: overrides.templateRuns ?? answering('templateRuns', { status: 'ok', templateId: 'shared-attribute' }) },
    entities: { read: overrides.entities ?? answering('entities', { ref: { sourceId: SOURCE, ...REF } }) },
    degrees: { preview: overrides.degrees ?? answering('degrees', { total: { quality: 'exact', value: 2, scope: 'x' } }) },
    expansions: { expand: overrides.expansions ?? answering('expansions', { nodes: [], edges: [], pages: [] }) },
    derivedNeighbors: { derive: overrides.derivedNeighbors ?? answering('derivedNeighbors', { ref: { sourceId: SOURCE, ...REF }, results: [{ ruleId: 'rule_one', ruleVersion: 3, count: { quality: 'exact', value: 1, scope: 'derived:neighbors' }, nodes: [], edges: [], warnings: [] }, { ruleId: 'rule_two', ruleVersion: 1, count: { quality: 'exact', value: 5, scope: 'derived:neighbors' }, nodes: [], edges: [], warnings: [] }] }) },
    edges: { read: overrides.edges ?? answering('edges', { semantics: 'derived' }) },
    searching: { search: overrides.searching ?? answering('searching', { sourceId: SOURCE }), ...(overrides.more === undefined ? {} : { more: overrides.more }) },
    paths: { find: overrides.paths ?? answering('paths', { status: 'ok', paths: [], nodes: [], edges: [], capReached: false, partial: false, elapsedMs: 1, warnings: [] }) },
    fileQueries: { run: overrides.fileQueries ?? answering('fileQueries', { status: 'ok', intent: 'byName', count: { quality: 'exact', value: 0, scope: 'rows' }, nodes: [], edges: [], notices: [], warnings: [] }) },
    mapping,
    views: wholeViewsOf(mapping),
  } as unknown as AskRunnerServices;
  const runnerFor = (scope = { sourceId: SOURCE, mask: true }) => createAskRunnerFactory(services)({ principal: principalFixture, traceId: 'tr-1', signal, ...(confirmPerson === undefined ? {} : { confirmPerson }) })(scope);
  return { calls, runnerFor, services };
}

const refusedWith = async (run: Promise<AskRun>) => {
  const answer = await run;
  if (answer.status !== 'refused') throw new Error('not refused');
  return answer.refusal;
};

describe('the run of a file query', () => {
  it('goes to the gate with the intent, the values as text, the source, the caller, the mask and the signal, and answers the typed result', async () => {
    const { calls, runnerFor } = rig();
    const answer = await runnerFor({ sourceId: SOURCE, mask: false }).run({ fileQuery: { intent: 'byName', values: { name: 'Ada' } } });
    expect(answer).toMatchObject({ status: 'ok', result: { templateId: 'file-query', result: { intent: 'byName' } } });
    expect(calls).toEqual([{ service: 'fileQueries', request: { traceId: 'tr-1', principal: principalFixture, sourceId: SOURCE, intent: 'byName', values: { name: 'Ada' }, mask: false, signal } }]);
  });

  it('is never a run of a template: no template service is called', async () => {
    const { calls, runnerFor } = rig();
    await runnerFor().run({ fileQuery: { intent: 'byName', values: { name: 'Ada' } } });
    expect(calls.map((call) => call.service)).toEqual(['fileQueries']);
  });
});

describe('a run that the gate or the services refuse', () => {
  it.each([
    ['a budget', new AppError('QUERY_BUDGET_EXCEEDED', { maxPage: 25, maxHops: 2 }), { code: 'QUERY_BUDGET_EXCEEDED', maxPage: 25, maxHops: 2 }],
    ['a timeout', new AppError('QUERY_TIMEOUT', { timeoutMs: 20000 }), { code: 'QUERY_TIMEOUT', timeoutMs: 20000 }],
    ['a busy source', new AppError('SOURCE_BUSY'), { code: 'SOURCE_BUSY' }],
    ['a source that is down', new AppError('SOURCE_UNAVAILABLE', undefined, 'refused'), { code: 'SOURCE_UNAVAILABLE', reason: 'refused' }],
    ['a source that waits after repeated timeouts', new AppError('SOURCE_UNAVAILABLE', { retryAfterMs: 5000 }, 'repeated-timeouts'), { code: 'SOURCE_UNAVAILABLE', reason: 'repeated-timeouts', retryAfterMs: 5000 }],
    ['a rate limit', new AppError('RATE_LIMITED', { retryAfterMs: 1000 }), { code: 'RATE_LIMITED', retryAfterMs: 1000 }],
    ['a source the caller lost access to', new AppError('ACCESS_DENIED', { reason: 'access-changed' }), { code: 'ACCESS_DENIED' }],
    ['a source the caller cannot read', new AppError('NOT_FOUND'), { code: 'NOT_FOUND' }],
    ['an audit that could not be written', new AppError('AUDIT_UNAVAILABLE'), { code: 'AUDIT_UNAVAILABLE' }],
    ['parameters the service refuses', new AppError('INVALID_REQUEST'), { code: 'ASK_INTENT_INVALID' }],
    ['a file query that the gate refuses for its text', new AppError('INVALID_REQUEST', { reason: 'file-query-text' }), { code: 'INVALID_REQUEST', reason: 'file-query-text' }],
    ['a file query that the gate refuses for the mask', new AppError('INVALID_REQUEST', { reason: 'file-query-masked' }), { code: 'INVALID_REQUEST', reason: 'file-query-masked' }],
    ['a file query that the gate refuses for what is hidden from the person', new AppError('INVALID_REQUEST', { reason: 'file-query-restricted' }), { code: 'INVALID_REQUEST', reason: 'file-query-restricted' }],
    ['a file query that the gate refuses for its result', new AppError('INVALID_REQUEST', { reason: 'file-query-result' }), { code: 'INVALID_REQUEST', reason: 'file-query-result' }],
    ['a reason that is not a file query\'s', new AppError('INVALID_REQUEST', { reason: 'export-too-large' }), { code: 'ASK_INTENT_INVALID' }],
  ])('comes back as the refusal of %s, with the code and details the manual route gives and no result', async (_name, error, refusal) => {
    const { runnerFor } = rig({ entities: vi.fn(async () => Promise.reject(error)) });
    expect(await refusedWith(runnerFor().run({ templateId: 'entity', params: { ref: REF } }))).toEqual(refusal);
  });

  it('gives only refusals the mount can answer', () => {
    for (const code of ['QUERY_BUDGET_EXCEEDED', 'QUERY_TIMEOUT', 'SOURCE_BUSY', 'SOURCE_UNAVAILABLE', 'RATE_LIMITED', 'ACCESS_DENIED', 'NOT_FOUND', 'AUDIT_UNAVAILABLE'] as const) {
      const refusal = refusalOfError(new AppError(code, code === 'QUERY_TIMEOUT' ? { timeoutMs: 5 } : undefined));
      expect(parseExtensionRefusal({ name: 'ExtensionRefusal', ...refusal })).toEqual(refusal);
    }
  });

  it.each([
    ['an error that is not the application’s', new Error('relation does not exist')],
    ['a request the client gave up', new RequestCancelled()],
    ['an internal error', new AppError('INTERNAL_ERROR')],
    ['an error of the service that has no refusal', new AppError('EVIDENCE_NOT_AVAILABLE')],
  ])('throws %s instead of turning it into a refusal', async (_name, error) => {
    const { runnerFor } = rig({ entities: vi.fn(async () => Promise.reject(error)) });
    await expect(runnerFor().run({ templateId: 'entity', params: { ref: REF } })).rejects.toBe(error);
  });

  it.each([
    ['shared-attribute', { ref: REF, limit: 0 }],
    ['linked-entities', { nothing: true }],
    ['entity', { ref: { entityType: 'node_a' } }],
    ['degree-preview', 'a-1'],
    ['expand', { ref: REF }],
    ['derived-rule-run', { ref: REF }],
    ['derived-edge-support', { ruleId: 'rule_one', ends: [REF] }],
    ['search', { entityTypes: ['node_a'] }],
    ['shortest-paths', { ends: [REF, REF], relTypes: [], maxHops: 3, limit: 5 }],
  ] as const)('refuses the parameters of a run of %s that are not the template’s as invalid parameters, and reads nothing', async (templateId, params) => {
    const { runnerFor, calls } = rig();
    expect(await refusedWith(runnerFor().run({ templateId, params }))).toEqual({ code: 'ASK_INTENT_INVALID' });
    expect(calls).toEqual([]);
  });

  it('refuses a rule the mapping does not hold as invalid parameters, and reads nothing', async () => {
    const { runnerFor, calls } = rig();
    expect(await refusedWith(runnerFor().run({ templateId: 'derived-rule-run', params: { ref: REF, ruleId: 'rule_missing' } }))).toEqual({ code: 'ASK_INTENT_INVALID' });
    expect(calls).toEqual([]);
  });
});

describe('what a run is bound to', () => {
  it.each([
    ['shared-attribute', { ref: REF, limit: 5 }, 'templateRuns'],
    ['entity', { ref: REF }, 'entities'],
    ['degree-preview', { ref: REF }, 'degrees'],
    ['expand', { ref: REF, neighborTypes: ['node_b'] }, 'expansions'],
    ['derived-rule-run', { ref: REF, ruleId: 'rule_one' }, 'derivedNeighbors'],
    ['derived-edge-support', { ruleId: 'rule_one', ends: [REF, { entityType: 'node_a', stableId: 'a-2' }] }, 'edges'],
    ['search', { entityTypes: ['node_a'], text: 'ref 77' }, 'searching'],
    ['shortest-paths', { ends: [REF, { entityType: 'node_a', stableId: 'a-2' }], relTypes: ['link_a'], maxHops: 3, limit: 5 }, 'paths'],
  ] as const)('reads a run of %s as the caller, on the source of the scope, with the trace, the mask and the abort signal of the request', async (templateId, params, service) => {
    const { runnerFor, calls } = rig();
    await runnerFor({ sourceId: SOURCE, mask: false }).run({ templateId, params });
    expect(calls.map((call) => call.service)).toEqual([service]);
    expect(calls[0]?.request).toMatchObject({ traceId: 'tr-1', principal: principalFixture, mask: false, signal, ...(templateId === 'derived-edge-support' ? {} : { sourceId: SOURCE }) });
  });

  it('names no source of its own: the source of the call is the scope’s whatever the parameters say', async () => {
    const { runnerFor, calls } = rig();
    await runnerFor({ sourceId: 'other', mask: true }).run({ templateId: 'entity', params: { ref: REF } });
    expect(calls[0]?.request['sourceId']).toBe('other');
  });
});

describe('the run of each template', () => {
  it('runs shared-attribute and linked-entities by the template run service, by their own IDs, and never as a continuation', async () => {
    const { runnerFor, calls } = rig();
    await runnerFor().run({ templateId: 'shared-attribute', params: { ref: REF, attributeType: 'attr_type', via: 'link_a', limit: 5 } });
    await runnerFor().run({ templateId: 'linked-entities', params: { ref: REF, targetType: 'node_b', maxHops: 2 } });
    expect(calls.map((call) => [call.request['id'], call.request['continue']])).toEqual([['shared-attribute', false], ['linked-entities', false]]);
    expect(calls[0]?.request['params']).toEqual({ ref: REF, attributeType: 'attr_type', via: 'link_a', limit: 5 });
  });

  it('sets the continue flag of the template run service only when the call says so, and no other service gets one', async () => {
    const { runnerFor, calls } = rig();
    await runnerFor().run({ templateId: 'shared-attribute', params: { ref: REF } });
    await runnerFor().run({ templateId: 'linked-entities', params: { ref: REF } }, { continue: true });
    await runnerFor().run({ templateId: 'entity', params: { ref: REF } }, { continue: true });
    await runnerFor().run({ templateId: 'expand', params: { ref: REF, neighborTypes: ['node_b'] } }, { continue: true });
    expect(calls.map((call) => [call.service, call.request['continue']])).toEqual([['templateRuns', false], ['templateRuns', true], ['entities', undefined], ['expansions', undefined]]);
  });

  it('answers each result with the template ID it came from', async () => {
    const { runnerFor } = rig();
    const answer = await runnerFor().run({ templateId: 'entity', params: { ref: REF } });
    expect(answer).toEqual({ status: 'ok', result: { templateId: 'entity', result: { ref: { sourceId: SOURCE, ...REF } } } });
  });

  it('reads an entity as one request of the caller, as its manual route does', async () => {
    const { runnerFor, calls } = rig();
    await runnerFor().run({ templateId: 'entity', params: { ref: REF } });
    expect(calls[0]?.request).toMatchObject({ entityType: 'node_a', stableId: 'a-1', rate: 'count' });
  });

  it('expands with both directions unless the run names one, and passes the types, the window and the limit', async () => {
    const { runnerFor, calls } = rig();
    await runnerFor().run({ templateId: 'expand', params: { ref: REF, neighborTypes: ['node_b'], relTypes: ['link_a'], window: { days: 30 }, limit: 10 } });
    await runnerFor().run({ templateId: 'expand', params: { ref: REF, neighborTypes: ['node_b'], direction: 'out' } });
    expect(calls[0]?.request).toMatchObject({ entityType: 'node_a', stableId: 'a-1', neighborTypes: ['node_b'], relTypes: ['link_a'], direction: 'both', window: { days: 30 }, limit: 10 });
    expect(calls[1]?.request).toMatchObject({ direction: 'out' });
    expect(calls[1]?.request).not.toHaveProperty('relTypes');
  });

  it('keeps only the rule of the run from the derived neighbors of the entity', async () => {
    const { runnerFor } = rig();
    const answer = await runnerFor().run({ templateId: 'derived-rule-run', params: { ref: REF, ruleId: 'rule_one' } });
    expect(answer).toMatchObject({ status: 'ok', result: { templateId: 'derived-rule-run', result: { results: [{ ruleId: 'rule_one', count: { value: 1 } }] } } });
    expect(JSON.stringify(answer)).not.toContain('rule_two');
  });

  it('answers a rule that gives nothing for the entity with an empty result with an exact count of 0, not an error', async () => {
    const { runnerFor } = rig({ derivedNeighbors: vi.fn(async () => ({ ref: { sourceId: SOURCE, ...REF }, results: [] })) });
    const answer = await runnerFor().run({ templateId: 'derived-rule-run', params: { ref: REF, ruleId: 'rule_one' } });
    expect(answer).toEqual({ status: 'ok', result: { templateId: 'derived-rule-run', result: { ref: { sourceId: SOURCE, ...REF }, results: [{ ruleId: 'rule_one', ruleVersion: 3, count: { quality: 'exact', value: 0, scope: 'derived:neighbors' }, nodes: [], edges: [], warnings: [] }] } } });
  });

  it('reads the support of a derived edge by the edge reader with both ends of the run in the source of the scope', async () => {
    const { runnerFor, calls } = rig();
    await runnerFor().run({ templateId: 'derived-edge-support', params: { ruleId: 'rule_one', ends: [REF, { entityType: 'node_a', stableId: 'a-2' }] } });
    expect(calls[0]?.request).toMatchObject({ ref: { sourceId: SOURCE, derived: { ruleId: 'rule_one', from: { sourceId: SOURCE, ...REF }, to: { sourceId: SOURCE, entityType: 'node_a', stableId: 'a-2' } } }, rate: 'count' });
  });

  it('searches the types of the run for its text as a parameter of the search, nothing else', async () => {
    const { runnerFor, calls } = rig();
    await runnerFor().run({ templateId: 'search', params: { entityTypes: ['node_a', 'node_b'], text: 'ref 77' } });
    expect(calls[0]?.request).toMatchObject({ text: 'ref 77', entityTypes: ['node_a', 'node_b'] });
  });
});

describe('the run of shortest-paths', () => {
  const ENDS = [REF, { entityType: 'node_a', stableId: 'a-2' }];
  const PARAMS = { ends: ENDS, relTypes: ['link_a', 'link_b'], maxHops: 3, limit: 5, direction: 'out' };

  it('reads the ends as the two ends of the paths service, with the types, hops, cap and direction of the intent, the mask, the trace and the abort signal, and answers the result whole', async () => {
    const { runnerFor, calls } = rig();
    const answer = await runnerFor({ sourceId: SOURCE, mask: false }).run({ templateId: 'shortest-paths', params: PARAMS });
    expect(calls).toEqual([{ service: 'paths', request: { traceId: 'tr-1', principal: principalFixture, sourceId: SOURCE, mask: false, signal, from: ENDS[0], to: ENDS[1], relTypes: ['link_a', 'link_b'], maxHops: 3, limit: 5, direction: 'out', continue: false } }]);
    expect(answer).toMatchObject({ status: 'ok', result: { templateId: 'shortest-paths', result: { status: 'ok', paths: [] } } });
  });

  it('leaves the direction out when the intent names none, and sets the continue flag only when the call says so', async () => {
    const { runnerFor, calls } = rig();
    const { direction: _direction, ...withoutDirection } = PARAMS;
    await runnerFor().run({ templateId: 'shortest-paths', params: withoutDirection });
    await runnerFor().run({ templateId: 'shortest-paths', params: withoutDirection }, { continue: true });
    expect(calls[0]?.request).not.toHaveProperty('direction');
    expect(calls.map((call) => call.request['continue'])).toEqual([false, true]);
  });

  it('answers the heavy stop of the service as the heavy result of the template', async () => {
    const heavy = { status: 'heavy', estimate: { quality: 'lowerBound', value: 500, scope: 'paths:estimate' }, threshold: 500, continueLimit: 25, warnings: [] };
    const { runnerFor } = rig({ paths: vi.fn(async () => heavy) });
    expect(await runnerFor().run({ templateId: 'shortest-paths', params: PARAMS })).toEqual({ status: 'ok', result: { templateId: 'shortest-paths', result: heavy } });
  });

  it.each([
    ['an end that is not in the source', new AppError('NOT_FOUND'), { code: 'NOT_FOUND' }],
    ['the two ends being one entity', new AppError('INVALID_REQUEST'), { code: 'ASK_INTENT_INVALID' }],
    ['hops above the source’s maximum', new AppError('QUERY_BUDGET_EXCEEDED', { maxHops: 3 }), { code: 'QUERY_BUDGET_EXCEEDED', maxHops: 3 }],
    ['a cap above the source’s path cap, with its figure', new AppError('QUERY_BUDGET_EXCEEDED', { pathResultsCap: 25 }), { code: 'QUERY_BUDGET_EXCEEDED', pathResultsCap: 25 }],
    ['a search that ran out of time with no path', new AppError('QUERY_TIMEOUT', { timeoutMs: 5000 }), { code: 'QUERY_TIMEOUT', timeoutMs: 5000 }],
  ])('comes back as the refusal of %s, with no result', async (_name, error, refusal) => {
    const { runnerFor } = rig({ paths: vi.fn(async () => Promise.reject(error)) });
    expect(await refusedWith(runnerFor().run({ templateId: 'shortest-paths', params: PARAMS }))).toEqual(refusal);
  });

  it('throws a cancelled request as it is, with no answer', async () => {
    const cancelled = new RequestCancelled();
    const { runnerFor } = rig({ paths: vi.fn(async () => Promise.reject(cancelled)) });
    await expect(runnerFor().run({ templateId: 'shortest-paths', params: PARAMS })).rejects.toBe(cancelled);
  });

  it('passes the abort signal of the request to the service', async () => {
    const { runnerFor, calls } = rig();
    await runnerFor().run({ templateId: 'shortest-paths', params: PARAMS });
    expect(calls[0]?.request['signal']).toBe(signal);
  });
});

describe('the look at the person before a run reads', () => {
  const changed = () => Promise.reject(new AppError('CONFLICT', { reason: 'read-access-changed' }));
  const refusal = { name: 'ExtensionRefusal', code: 'CONFLICT', reason: 'read-access-changed' };
  const handed = (request: unknown): Promise<void> | undefined => (request as { readonly confirmPerson?: () => Promise<void> }).confirmPerson?.();
  const OTHER_END = { entityType: 'node_a', stableId: 'a-2' };

  it.each([
    ['a file query', { fileQuery: { intent: 'byName', values: { name: 'Ada' } } }],
    ['an entity', { templateId: 'entity', params: { ref: REF } }],
    ['a degree preview', { templateId: 'degree-preview', params: { ref: REF } }],
    ['an expansion', { templateId: 'expand', params: { ref: REF, neighborTypes: ['node_b'] } }],
    ['a derived rule', { templateId: 'derived-rule-run', params: { ref: REF, ruleId: 'rule_one' } }],
    ['the support of a derived edge', { templateId: 'derived-edge-support', params: { ruleId: 'rule_one', ends: [REF, OTHER_END] } }],
    ['a search', { templateId: 'search', params: { entityTypes: ['node_a'], text: 'ref 77' } }],
    ['the shortest paths', { templateId: 'shortest-paths', params: { ends: [REF, OTHER_END], relTypes: ['link_a'], maxHops: 3, limit: 5 } }],
  ] as const)('throws the refusal of the look for %s, a continued run too, and reads nothing', async (_name, asked) => {
    const { calls, runnerFor } = rig({}, changed);
    for (const options of [undefined, { continue: true }]) await expect(runnerFor().run(asked, options)).rejects.toMatchObject(refusal);
    expect(calls).toEqual([]);
  });

  it.each([
    ['a search narrowed to one group', (runner: ReturnType<ReturnType<typeof rig>['runnerFor']>) => runner.searchNarrowed?.({ params: { text: 'ref 77', entityTypes: ['node_a'] }, narrow: { group: 'exact' } })],
    ['the next page of a search', (runner: ReturnType<ReturnType<typeof rig>['runnerFor']>) => runner.resume?.({ templateId: 'search', params: { text: 'ref 77', entityTypes: ['node_a'] }, resume: { group: 'exact', cursor: 'cursor-1' } })],
    ['the next page of an expansion', (runner: ReturnType<ReturnType<typeof rig>['runnerFor']>) => runner.resume?.({ templateId: 'expand', params: { ref: REF, neighborTypes: ['node_b'], direction: 'both', limit: 10 }, resume: { cursor: 'cursor-1' } })],
  ] as const)('throws the refusal of the look for %s, and reads nothing', async (_name, send) => {
    const more = vi.fn(async () => ({}));
    const { calls, runnerFor } = rig({ more }, changed);
    await expect(send(runnerFor())).rejects.toMatchObject(refusal);
    expect(calls).toEqual([]);
    expect(more).not.toHaveBeenCalled();
  });

  it('throws an error the look could not be made with as it was', async () => {
    const failure = new AppError('INTERNAL_ERROR');
    const { calls, runnerFor } = rig({}, () => Promise.reject(failure));
    await expect(runnerFor().run({ templateId: 'entity', params: { ref: REF } })).rejects.toBe(failure);
    expect(calls).toEqual([]);
  });

  it.each(['shared-attribute', 'linked-entities'] as const)('hands the look to the run of %s, which takes it once it is planned', async (templateId) => {
    const { calls, runnerFor } = rig({}, changed);
    await runnerFor().run({ templateId, params: templateId === 'shared-attribute' ? { ref: REF } : { ref: REF, targetType: 'node_b' } });
    expect(calls).toMatchObject([{ service: 'templateRuns' }]);
    await expect(handed(calls[0]?.request)).rejects.toMatchObject(refusal);
  });

  it('hands the look to the run of a saved pattern', async () => {
    const run = vi.fn(async (_request: unknown) => ({ status: 'ok' }));
    // asserted, because only the services a saved pattern run reaches are given
    const services = { savedRuns: { find: vi.fn(async () => ({ sourceId: SOURCE, version: 1 })), run }, mapping, views: wholeViewsOf(mapping) } as unknown as AskRunnerServices;
    const runner = createAskRunnerFactory(services)({ principal: principalFixture, traceId: 'tr-1', confirmPerson: changed })({ sourceId: SOURCE, mask: true });
    await runner.run({ templateId: SAVED_PATTERN_TEMPLATE_ID, params: { patternId: '0192f000-0000-7000-8000-000000000001', patternVersion: 1, ref: REF } });
    await expect(handed(run.mock.calls[0]?.[0])).rejects.toMatchObject(refusal);
  });
});

describe('a run under a page that was saved after the start', () => {
  const file = mapping.sources[0]?.budgets;
  if (file === undefined) throw new Error('the mapping has no source');
  const saved = { ...file, maxPage: 7, pathResultsCap: 4, defaultPage: 7 };
  const lowered = () => {
    const built = rig();
    const views = wholeViewsOf(mapping);
    const services = { ...built.services, views: { requireView: async (asked: Parameters<typeof views.requireView>[0]) => ((held) => ({ ...held, view: { ...held.view, source: { ...held.view.source, budgets: saved } } }))(await views.requireView(asked)) } } as AskRunnerServices;
    return { calls: built.calls, runner: createAskRunnerFactory(services)({ principal: principalFixture, traceId: 'tr-1', signal })({ sourceId: SOURCE, mask: false }) };
  };
  const expand = (limit: number) => ({ templateId: 'expand' as const, params: { ref: REF, neighborTypes: ['node_b'], limit } });
  const paths = (limit: number) => ({ templateId: 'shortest-paths' as const, params: { ends: [REF, { ...REF, stableId: 'a-2' }], relTypes: ['LINKS'], maxHops: 2, limit } });

  it.each([
    ['an expansion that asks for more', expand(20), 7],
    ['an expansion that asks for less', expand(3), 3],
    ['a shared attribute run', { templateId: 'shared-attribute' as const, params: { ref: REF, limit: 20 } }, 7],
    ['paths, which the path cap bounds too', paths(10), 4],
  ])('asks for no more rows than it holds: %s', async (_name, asked, rows) => {
    const { calls, runner } = lowered();
    expect((await runner.run(asked)).status).toBe('ok');
    const [call] = calls;
    expect(call?.request['limit'] ?? (call?.request['params'] as { limit?: number } | undefined)?.limit).toBe(rows);
  });

  it('leaves a number that the file does not allow as it was asked, so the service refuses it as before', async () => {
    const { calls, runner } = lowered();
    await runner.run(expand(file.maxPage + 1));
    expect(calls[0]?.request['limit']).toBe(file.maxPage + 1);
  });
});
