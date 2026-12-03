import { rmSync } from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { AuditEvent } from '@neburyx/contracts';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Seams } from '../seams/seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { TestExecutor, TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { plainNode } from '../testing/normalize-fixtures.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [], budgets: { requests_per_minute: 60 } })), 'neburyx.yaml');

type Answer = (templateId: string) => { readonly status: 'rows'; readonly rows: readonly unknown[] } | { readonly status: 'timeout' };

const WIDGET_ROWS: Answer = () => ({ status: 'rows', rows: [{ i: 0, n: plainNode(['Widget'], { widgetId: 'W-1' }, '4:s:W-1'), dup: false }] });

async function started(readAudit: { record(event: AuditEvent): Promise<void> }, answer: Answer = WIDGET_ROWS) {
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const queued: AuditEvent[] = [];
  const seams: Seams = { ...communitySeams(), audit: { record: (event) => (queued.push(event), Promise.resolve()) }, readAudit };
  const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(source)), async (call) => (call.templateId === 'entity-load-many' ? (answer(call.templateId) as never) : { status: 'rows' as const, rows: [] })));
  const parts = testSourceGate(mapping, { executor, seams, referenceKeys: TEST_REFERENCE_KEYS });
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: parts.gate, seams, referenceKeys: TEST_REFERENCE_KEYS });
  return { app, queued };
}

const read = (app: Awaited<ReturnType<typeof started>>['app']) => app.inject({ method: 'POST', url: '/v1/graph/read-refs', payload: { sourceId: 'demo', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }] } });

const INDEX_READ = 'source.schema_indexes';
const failsExceptIndexRead = (attempts: AuditEvent[]) => ({ record: (event: AuditEvent) => (attempts.push(event), event.action === INDEX_READ ? Promise.resolve() : Promise.reject(new Error('CANARY-DRIVER-TEXT W-1'))) });

describe('a read through the gate with its audit event required', () => {
  it('is not answered until its event is stored, and then with its normal result', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const seen: string[] = [];
    const { app } = await started({
      async record(event) {
        seen.push(event.action);
        if (event.action !== INDEX_READ) await held;
      },
    });
    let answered = false;
    const pending = read(app).then((response) => ((answered = true), response));
    await vi.waitFor(() => expect(seen).toContain('entity.load'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(answered).toBe(false);
    release();
    const response = await pending;
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ nodes: [{ ref: { stableId: 'W-1' } }] });
    await app.close();
  });

  it('is refused with AUDIT_UNAVAILABLE and returns no data when its event cannot be stored', async () => {
    const attempts: AuditEvent[] = [];
    const { app } = await started(failsExceptIndexRead(attempts));
    const response = await read(app);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE', retryable: true } });
    const text = response.body;
    expect(text).not.toContain('W-1');
    expect(text).not.toContain('CANARY-DRIVER-TEXT');
    expect(text).not.toContain('nodes');
    // one attempt for the read, none repeated
    expect(attempts.filter((event) => event.action === 'entity.load').map((event) => event.result)).toEqual(['success']);
    await app.close();
  });

  it('refuses the read, with no data, when the event of the index read that guards it cannot be stored: the data read may have run, since its event is stored with the index read\'s, but nothing of it is released', async () => {
    const reads: string[] = [];
    const [source] = mapping.sources;
    if (source === undefined) throw new Error('the mapping has no source');
    const seams: Seams = { ...communitySeams(), readAudit: { record: () => Promise.reject(new Error('down')) } };
    const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(source)), async (call) => (reads.push(call.templateId), { status: 'rows' as const, rows: [] })));
    const parts = testSourceGate(mapping, { executor, seams, referenceKeys: TEST_REFERENCE_KEYS });
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: parts.gate, seams, referenceKeys: TEST_REFERENCE_KEYS });
    const response = await read(app);
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('AUDIT_UNAVAILABLE');
    expect(response.body).not.toMatch(/W-1|"nodes"/);
    await app.close();
  });

  it('never takes the event of a read to the queue of ordinary events', async () => {
    const { app, queued } = await started({ record: () => Promise.resolve() });
    expect((await read(app)).statusCode).toBe(200);
    expect(queued.filter((event) => event.action === 'entity.load')).toEqual([]);
    await app.close();
  });

  it('keeps the error of a read that failed when the event of that failure cannot be stored either', async () => {
    const attempts: AuditEvent[] = [];
    const { app } = await started(failsExceptIndexRead(attempts), () => ({ status: 'timeout' }));
    const response = await read(app);
    expect(response.statusCode).not.toBe(200);
    expect(response.json().error.code).not.toBe('AUDIT_UNAVAILABLE');
    expect(attempts.some((event) => event.action === 'entity.load' && event.result !== 'success')).toBe(true);
    await app.close();
  });
});
