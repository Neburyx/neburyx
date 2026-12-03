import { rmSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { el, exportWebRoot, startExportRig } from '../testing/export-rig.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const view = (format: 'json' | 'csv' | 'png') => ({ kind: 'view', format, entities: [el('widget', 'W-1'), el('widget', 'W-2')] });
const table = { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', 'type'], rows: [el('widget', 'W-1')] };

describe('an export whose read cannot be audited', () => {
  it.each([
    ['json', view('json')],
    ['csv', view('csv')],
    ['png', view('png')],
    ['table csv', table],
  ] as const)('is refused whole with AUDIT_UNAVAILABLE when the store refuses the event of the %s export read: no row, no file, and no event of the export', async (_name, body) => {
    let down = false;
    const rig = await startExportRig({ failAudit: (action) => down && action === 'entity.load' });
    const investigation = await rig.open();
    down = true;
    const response = await rig.create(investigation.id, body);
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('AUDIT_UNAVAILABLE');
    expect(response.body).not.toMatch(/W-1|W-2/);
    expect(rig.store.exports.rows.filter((row) => row.status === 'ready')).toEqual([]);
    expect(await rig.files.list()).toEqual([]);
    expect(rig.events.filter((event) => event.action === 'export.create')).toEqual([]);
    await rig.stop();
  });

  it('keeps the event of the read, and nothing of the export, when the event of the export itself is then refused: no file stays and the row is failed', async () => {
    const rig = await startExportRig({ failAudit: (action) => action === 'export.create' });
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, view('json'));
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE', retryable: true } });
    expect(rig.events.map((event) => event.action)).toContain('entity.load');
    expect(rig.events.filter((event) => event.action === 'export.create')).toEqual([]);
    expect(rig.store.exports.rows).toMatchObject([{ status: 'failed', storageKey: null }]);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });

  it('hands out no bytes of a ready export when the event of the download is refused, and the file stays for a retry', async () => {
    let down = false;
    const rig = await startExportRig({ failAudit: (action) => down && action === 'export.download' });
    const investigation = await rig.open();
    const made = await rig.create(investigation.id, view('json'));
    expect(made.statusCode).toBe(201);
    down = true;
    const refused = await rig.download(made.json().id);
    expect(refused.statusCode).toBe(503);
    expect(refused.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE', retryable: true } });
    expect(refused.rawPayload.length).toBeLessThan(500);
    down = false;
    const again = await rig.download(made.json().id);
    expect(again.statusCode).toBe(200);
    expect(again.headers['content-type']).toContain('json');
    await rig.stop();
  });
});
