import { searchResultSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { declaredTypesIn } from '../identity/source-decision.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Seams } from '../seams/seams.js';
import { changingRecord } from '../testing/changing-record.js';
import { gateRequest, TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { postSearch, searchMappingOf, startSearchApp, widget, type SearchAppOptions } from '../testing/search-app.js';
import { schemaAnswer, withSchema } from '../testing/search-fixtures.js';

const TEXT = 'needle-text-9042';
const body = { sourceId: 'demo', text: TEXT };

const busy: Seams['coordinator'] = { acquireRead: () => Promise.resolve({ status: 'busy' }) };
const noData = () => Promise.resolve({ status: 'rows', rows: [] } as const);
const unlistable: SearchAppOptions = { ownSchema: true, respond: withSchema(() => schemaAnswer([], true), noData) };
const refusing: Seams['policy'] = { authorizeSource: () => Promise.resolve({ allowed: false, reason: 'denied' }) };

const FAILURES: readonly (readonly [string, SearchAppOptions, number, string, string])[] = [
  ['a read that exceeds the source timeout', { respond: () => Promise.resolve({ status: 'timeout' }) }, 504, 'QUERY_TIMEOUT', 'failed'],
  ['a source that is busy', { coordinator: busy }, 503, 'SOURCE_BUSY', 'failed'],
  ['a source that is down', { respond: () => Promise.resolve({ status: 'unavailable', reason: 'unreachable' }) }, 503, 'SOURCE_UNAVAILABLE', 'failed'],
  ['a source whose indexes cannot be listed whole', unlistable, 503, 'SOURCE_UNAVAILABLE', 'refused'],
  ['a principal the policy refuses (answered as a source that is not configured)', { policy: refusing }, 404, 'NOT_FOUND', 'denied'],
];

describe('a search that fails', () => {
  it.each(FAILURES)('answers %s with its code, no partial hit, and one audit event of the matching result', async (_name, options, status, code, result) => {
    const { app, events, store } = await startSearchApp(options);
    const response = await postSearch(app, body);
    expect(response.statusCode).toBe(status);
    expect(response.json().error).toMatchObject({ code, traceId: expect.any(String) });
    expect(response.json()).not.toHaveProperty('exact');
    expect(events.filter((event) => event.action === 'entity.search')).toEqual([expect.objectContaining({ result, sourceId: 'demo' })]);
    expect(store.investigations).toEqual([]);
    expect(store.drafts).toEqual([]);
    await app.close();
  });

  it('fails whole, with no group of hits, where the record of the type rules cannot be read for a later group', async () => {
    const record = changingRecord();
    const { app, executor } = await startSearchApp({
      declaredTypesOf: declaredTypesIn(searchMappingOf(), TEST_REFERENCE_KEYS.ruleVersion, record.read),
      rows: [widget(1)],
      between: (parts) => ({ ...parts, gate: { ...parts.gate, run: (request) => (request.templateId === 'search-facets' ? (record.fail(), parts.gate.run(request).finally(record.restore)) : parts.gate.run(request)), runMany: (requests) => parts.gate.runMany(requests) } }),
    });
    const response = await postSearch(app, body);
    expect([response.statusCode, response.json().error?.code]).toEqual([500, 'INTERNAL_ERROR']);
    expect(response.json()).not.toHaveProperty('exact');
    expect(executor.calls.map((call) => call.templateId)).toContain('entity-search');
    await app.close();
  });

  it('answers a source the person may not read exactly as a source that is not configured: one status, one body apart from the trace, and no read', async () => {
    const unreadable = await startSearchApp({ policy: refusing });
    const missing = await startSearchApp();
    const first = await postSearch(unreadable.app, body);
    const second = await postSearch(missing.app, { ...body, sourceId: 'absent' });
    expect([first.statusCode, second.statusCode]).toEqual([404, 404]);
    const withoutTrace = (response: typeof first) => ({ ...response.json(), error: { ...response.json().error, traceId: undefined } });
    expect(withoutTrace(first)).toEqual(withoutTrace(second));
    expect(unreadable.executor.calls).toEqual([]);
    await unreadable.app.close();
    await missing.app.close();
  });

  it('answers a refusal of the gate after the first check allowed the source as the same NOT_FOUND, with the gate\'s one denied event', async () => {
    let asks = 0;
    const later = { authorizeSource: () => Promise.resolve(++asks === 1 ? ({ allowed: true } as const) : ({ allowed: false, reason: 'denied' } as const)) };
    const { app, events, executor } = await startSearchApp({ policy: later });
    const response = await postSearch(app, body);
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('NOT_FOUND');
    expect(events.filter((event) => event.action === 'entity.search')).toEqual([expect.objectContaining({ result: 'denied', sourceId: 'demo' })]);
    expect(executor.calls).toEqual([]);
    await app.close();
  });

  it('makes no data read for a source whose indexes cannot be listed whole, for a principal the policy refuses or for a busy source', async () => {
    for (const options of [unlistable, { policy: refusing }, { coordinator: busy }]) {
      const { app, executor } = await startSearchApp(options);
      await postSearch(app, body);
      expect(executor.calls.filter((call) => call.templateId !== 'schema-indexes')).toEqual([]);
      await app.close();
    }
  });

  it.each([
    ['a source that is down', { respond: () => Promise.resolve({ status: 'unavailable', reason: 'unreachable' } as const) }, 'unreachable', 'The source did not answer. Try again shortly.', true],
    ['a source that refuses the login', { respond: () => Promise.resolve({ status: 'unavailable', reason: 'authentication' } as const) }, 'authentication', 'The source refused the login. Ask an administrator.', false],
    ['a source whose indexes cannot be listed whole', unlistable, 'index-list-unreadable', "The source's indexes could not be listed, so the read was not run.", false],
  ] satisfies [string, SearchAppOptions, string, string, boolean][])('names the reason of %s, with its sentence and whether to retry', async (_name, options, reason, message, retryable) => {
    const { app } = await startSearchApp(options);
    const response = await postSearch(app, body);
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toMatchObject({ code: 'SOURCE_UNAVAILABLE', message, retryable, details: { reason } });
    await app.close();
  });

  it('tells the timeout of the source in the error of a read that timed out, and nothing else of it', async () => {
    const { app } = await startSearchApp({ mapping: searchMappingOf({ budgets: { timeout_ms: 3000 } }), respond: () => Promise.resolve({ status: 'timeout' }) });
    const response = await postSearch(app, body);
    expect(response.json().error.details).toEqual({ timeoutMs: 3000 });
    await app.close();
  });

  it('puts no typed text, query text or source address in any error body, log line or audit event', async () => {
    for (const [, options] of FAILURES) {
      const parts = await startSearchApp(options);
      const response = await postSearch(parts.app, body);
      const everything = [response.body, parts.lines.join('\n'), JSON.stringify(parts.events)].join('\n');
      expect(everything).not.toContain(TEXT);
      expect(everything).not.toContain('MATCH');
      expect(everything).not.toContain(parts.mapping.sources[0]?.uri ?? 'no uri');
      await parts.app.close();
    }
  });

  it('records a request the gate refuses as refused, and refuses a search whose event the store does not take', async () => {
    const parts = await startSearchApp();
    const refused = gateRequest({ sourceId: 'demo', templateId: 'entity-search', limit: 25, params: { text: TEXT, targets: [{ entityType: 'widget', property: 'status' }] } });
    await expect(parts.gate.run(refused)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(parts.events).toEqual([expect.objectContaining({ action: 'entity.search', result: 'refused' })]);
    await parts.app.close();
    const failing: Seams['audit'] = { record: () => Promise.reject(new Error('the audit store is down')) };
    const still = await startSearchApp({ readAudit: failing });
    const response = await postSearch(still.app, { sourceId: 'demo', text: 'W-001' });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('AUDIT_UNAVAILABLE');
    await still.app.close();
    expect(communitySeams().audit).toBeDefined();
  });
});
