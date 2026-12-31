import { rmSync } from 'node:fs';
import { exportSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { el, exportWebRoot, startExportRig, type ExportRig } from '../testing/export-rig.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const two = { kind: 'view', format: 'json', entities: [el('widget', 'W-1'), el('widget', 'W-2')] };
const UNKNOWN = '0192f000-0000-7000-8000-000000000999';
const eventsOf = (rig: ExportRig, action: string) => rig.events.filter((event) => event.action === action).map((event) => [event.result, event.investigationId]);

describe('the investigation an export event names', () => {
  it('is named when a file is made and when it is downloaded', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const record = exportSchema.parse((await rig.create(investigation.id, two)).json());
    await rig.download(record.id);
    expect(eventsOf(rig, 'export.create')).toEqual([['success', investigation.id]]);
    expect(eventsOf(rig, 'export.download')).toEqual([['success', investigation.id]]);
    await rig.stop();
  });

  it('is named when the person may not export, only for an investigation of theirs', async () => {
    const who: { role: 'investigator' | 'viewer' } = { role: 'investigator' };
    const rig = await startExportRig({ principal: () => ({ role: who.role }), capabilities: () => 'by-role' });
    const investigation = await rig.open();
    who.role = 'viewer';
    expect((await rig.create(investigation.id, two)).statusCode).toBe(403);
    expect((await rig.create(UNKNOWN, two)).statusCode).toBe(403);
    expect(eventsOf(rig, 'export.create')).toEqual([['denied', investigation.id], ['denied', undefined]]);
    await rig.stop();
  });

  it('is not named for an investigation that does not exist', async () => {
    const rig = await startExportRig();
    expect((await rig.create(UNKNOWN, two)).statusCode).toBe(404);
    expect(rig.events.filter((event) => event.investigationId !== undefined)).toEqual([]);
    await rig.stop();
  });

  it('is named when a table that does not fit what was read is refused', async () => {
    const rig = await startExportRig({ links: ['L-1'] });
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['title'], rows: [el('widget', 'W-2')], supporting: { edges: [{ type: 'MADE_FROM', stableId: 'L-1' }] } });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    for (const [, named] of eventsOf(rig, 'export.create')) expect(named).toBe(investigation.id);
    await rig.stop();
  });
});
