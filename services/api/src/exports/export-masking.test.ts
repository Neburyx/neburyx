import { rmSync } from 'node:fs';
import { exportSchema, pngExportSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { el, exportWebRoot, startExportRig, type ExportRig } from '../testing/export-rig.js';
import { maskingPolicy } from '../testing/masking-policy.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const view = (format: string, extra: object = {}) => ({ kind: 'view', format, entities: [el('widget', 'W-1'), el('widget', 'W-2')], ...extra });
const table = { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', 'type', 'keyProperty', 'source'], rows: [el('widget', 'W-1')], mask: false };

const fileText = async (rig: ExportRig, at = 0): Promise<string> => {
  const row = rig.store.exports.rows[at];
  return (await rig.files.read(row?.storageKey ?? ''))?.toString('utf8') ?? '';
};
const created = (rig: ExportRig) => rig.events.filter((event) => event.action === 'export.create' && event.result === 'success');

async function started(options: Parameters<typeof startExportRig>[0] = {}) {
  const floor = { on: true };
  const rig = await startExportRig({ policy: maskingPolicy(() => floor.on), name: (id) => `Ana Silva ${id}`, widgetMapping: { display: { key_properties: ['widgetId', 'ownerName'] } }, ...options });
  const investigation = await rig.open();
  return { rig, floor, id: investigation.id };
}

describe.each([['json'], ['csv']])('a %s export of a person the policy masks', (format) => {
  it('is the masked file, says so in its record and its event, and is handed out', async () => {
    const { rig, id } = await started();
    const response = await rig.create(id, view(format, { mask: false }));
    expect(response.statusCode).toBe(201);
    expect(rig.store.exports.rows[0]).toMatchObject({ masked: true, maskedFieldCount: 1 });
    const text = await fileText(rig);
    expect(text).toContain('masking: 1 critical fields masked');
    expect(text).not.toContain('Ana');
    expect(created(rig)[0]?.detail).toMatchObject({ export: { maskedFields: 1 } });
    expect((await rig.download(exportSchema.parse(response.json()).id)).statusCode).toBe(200);
    await rig.stop();
  });

  it('says that masking is on when the file had nothing to mask', async () => {
    const { rig, id } = await started();
    expect((await rig.create(id, { kind: 'view', format, entities: [el('gadget', 'GT-1')] })).statusCode).toBe(201);
    expect(await fileText(rig)).toContain('masking: on · 0 fields masked');
    expect(rig.store.exports.rows[0]).toMatchObject({ masked: true, maskedFieldCount: 0 });
    await rig.stop();
  });
});

describe('a table export of a person the policy masks', () => {
  it('is the masked file whatever was asked', async () => {
    const { rig, id } = await started();
    expect((await rig.create(id, table)).statusCode).toBe(201);
    const text = await fileText(rig);
    expect(text).toContain('masking: 1 critical fields masked');
    expect(text).not.toContain('Ana');
    expect(rig.store.exports.rows[0]).toMatchObject({ masked: true });
    await rig.stop();
  });
});

describe('a picture export of a person the policy masks', () => {
  it('answers the masked header and audit fields and stores no file', async () => {
    const { rig, id } = await started();
    const response = await rig.create(id, view('png', { mask: false }));
    expect(pngExportSchema.parse(response.json()).header.lines).toContain('masking: 1 critical fields masked');
    expect(created(rig)[0]?.detail).toMatchObject({ export: { maskedFields: 1 } });
    expect(rig.store.exports.rows).toEqual([]);
    await rig.stop();
  });
});

describe('an export whose event cannot be written, under the policy', () => {
  it('keeps no file and a failed record', async () => {
    const { rig, id } = await started({ failAudit: (action) => action === 'export.create' });
    expect((await rig.create(id, view('json'))).statusCode).toBe(503);
    expect(rig.store.exports.rows).toMatchObject([{ status: 'failed' }]);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });
});

describe('a file that was made without the mask', () => {
  it('is not handed to a person the policy now masks', async () => {
    const { rig, floor, id } = await started();
    floor.on = false;
    const made = exportSchema.parse((await rig.create(id, view('json'))).json());
    expect(await fileText(rig)).toContain('Ana Silva');
    floor.on = true;
    const response = await rig.download(made.id);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { details: { reason: 'access-changed' } } });
    expect(response.body).not.toContain('Ana');
    await rig.stop();
  });

  it('is still handed out with no policy', async () => {
    const { rig, floor, id } = await started();
    floor.on = false;
    const made = exportSchema.parse((await rig.create(id, view('json'))).json());
    expect((await rig.download(made.id)).statusCode).toBe(200);
    await rig.stop();
  });
});
