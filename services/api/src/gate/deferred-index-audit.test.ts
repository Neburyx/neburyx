import { describe, expect, it, vi } from 'vitest';
import type { AuditEvent } from '../seams/seams.js';
import { startSearchApp, widget } from '../testing/search-app.js';

const URL = '/v1/entities/demo/widget/W-001';
const INDEX_ACTION = 'source.schema_indexes';

describe('the event of the index read a data read makes for itself', () => {
  it('is started at once and waited for with the event of the data read, so a read pays for one wait and not for two', async () => {
    const attempts: string[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const readAudit = { record: (event: AuditEvent) => (attempts.push(event.action), event.action === INDEX_ACTION ? held : Promise.resolve()) };
    const { app } = await startSearchApp({ rows: [widget(1)], readAudit });
    let answered = false;
    const pending = app.inject({ method: 'GET', url: URL }).then((response) => ((answered = true), response));
    // the data read ran and its own event was asked for while the event of the index read is still held
    await vi.waitFor(() => expect(attempts).toEqual([INDEX_ACTION, 'entity.load']));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(answered).toBe(false);
    release();
    const response = await pending;
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('W-001');
    await app.close();
  });

  it('refuses the read whole, with no data, when only the event of the index read cannot be stored', async () => {
    const readAudit = { record: (event: AuditEvent) => (event.action === INDEX_ACTION ? Promise.reject(new Error('down')) : Promise.resolve()) };
    const { app } = await startSearchApp({ rows: [widget(1)], readAudit });
    const response = await app.inject({ method: 'GET', url: URL });
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toMatchObject({ code: 'AUDIT_UNAVAILABLE', retryable: true });
    expect(response.body).not.toContain('W-001');
    await app.close();
  });

  it('refuses the read whole, with no data, when only the event of the data read cannot be stored, and does not leave the index event unhandled', async () => {
    const readAudit = { record: (event: AuditEvent) => (event.action === 'entity.load' ? Promise.reject(new Error('down')) : Promise.resolve()) };
    const { app } = await startSearchApp({ rows: [widget(1)], readAudit });
    const response = await app.inject({ method: 'GET', url: URL });
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain('W-001');
    await app.close();
  });

  it('keeps the error of a data read that failed, and handles the refusal of the index event that comes after it', async () => {
    const readAudit = { record: (event: AuditEvent) => (event.action === INDEX_ACTION ? new Promise<void>((_, reject) => setTimeout(() => reject(new Error('down')), 30)) : Promise.resolve()) };
    const { app } = await startSearchApp({ rows: [widget(1)], respond: () => Promise.resolve({ status: 'unavailable' as const, reason: 'unreachable' as const }), readAudit });
    const response = await app.inject({ method: 'GET', url: URL });
    // the answer of the failed read, not the loss of an event
    expect(response.json().error.code).not.toBe('AUDIT_UNAVAILABLE');
    await new Promise((resolve) => setTimeout(resolve, 60));
    await app.close();
  });

  it('keeps the source error of an index read that failed for a reason other than a refused listing, when its failed event is lost too', async () => {
    const readAudit = { record: (event: AuditEvent) => (event.action === INDEX_ACTION ? Promise.reject(new Error('down')) : Promise.resolve()) };
    const { app } = await startSearchApp({ rows: [widget(1)], readAudit, ownSchema: true, respond: (call) => Promise.resolve(call.templateId === 'schema-indexes' ? { status: 'unavailable' as const, reason: 'unreachable' as const } : { status: 'rows' as const, rows: [] }) });
    const response = await app.inject({ method: 'GET', url: URL });
    expect(response.statusCode).not.toBe(200);
    expect(response.body).toContain('SOURCE_UNAVAILABLE');
    expect(response.body).not.toContain('AUDIT_UNAVAILABLE');
    await app.close();
  });

  it('refuses a search, with no data, when the source refused the index list and the event of that read cannot be stored', async () => {
    const readAudit = { record: (event: AuditEvent) => (event.action === INDEX_ACTION ? Promise.reject(new Error('down')) : Promise.resolve()) };
    const { app } = await startSearchApp({ rows: [widget(1)], readAudit, ownSchema: true, respond: (call) => Promise.resolve(call.templateId === 'schema-indexes' ? { status: 'unavailable' as const, reason: 'refused' as const } : { status: 'rows' as const, rows: [widget(1)] }) });
    const response = await app.inject({ method: 'POST', url: '/v1/search/entities', payload: { sourceId: 'demo', text: 'W-001' } });
    expect(response.statusCode).not.toBe(200);
    expect(response.body).not.toContain('W-001');
    await app.close();
  });
});
