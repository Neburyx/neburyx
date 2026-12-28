import { rmSync } from 'node:fs';
import { exportSchema, pngExportSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { el, exportWebRoot, startExportRig, type ExportRig } from '../testing/export-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { grantedOn, revealingPolicy } from '../testing/masking-policy.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const view = (format: string, extra: object = {}) => ({ kind: 'view', format, entities: [el('widget', 'W-1'), el('widget', 'W-2')], ...extra });
const table = (extra: object = {}) => ({ kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', 'type', 'keyProperty', 'source'], rows: [el('widget', 'W-1')], ...extra });
const VALUE = 'Ana Silva';

const fileText = async (rig: ExportRig, at = 0): Promise<string> => (await rig.files.read(rig.store.exports.rows[at]?.storageKey ?? ''))?.toString('utf8') ?? '';
const reveals = (rig: ExportRig) => rig.events.filter((event) => event.action === 'sensitive.access' && event.result === 'success');

async function started(options: Parameters<typeof startExportRig>[0] = {}) {
  const person = { viewSensitive: true };
  const rig = await startExportRig({ policy: revealingPolicy(), principal: () => grantedOn(person.viewSensitive), name: (id) => `${VALUE} ${id}`, widgetMapping: { display: { key_properties: ['widgetId', 'ownerName'] } }, ...options });
  const investigation = await rig.open();
  return { rig, person, id: investigation.id };
}

const madeWithValues = async (rig: ExportRig, id: string, body: unknown) => {
  const response = await rig.create(id, body);
  expect(response.statusCode).toBe(201);
  return exportSchema.parse(response.json());
};

describe('a file with values asked for without them, with a writer that rejects', () => {
  it('is refused the same, and stays', async () => {
    const { rig, id } = await started({ directAudit: true, failAudit: (action) => action === 'export.download' });
    const made = await madeWithValues(rig, id, view('json', { mask: false }));
    const refused = await rig.download(made.id, true);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'ready' });
    await rig.stop();
  });
});

describe.each([
  ['a JSON export', view('json', { mask: false })],
  ['a CSV export', view('csv', { mask: false })],
  ['a table export', table({ mask: false })],
])('%s with values of a person who may reveal', (_name, body) => {
  it('holds them, after an event of the reveal, and says nothing was masked', async () => {
    const { rig, id } = await started();
    await madeWithValues(rig, id, body);
    expect(rig.store.exports.rows[0]).toMatchObject({ masked: false, maskedFieldCount: 0 });
    // a CSV view export is a zip, stored without compression
    expect(await fileText(rig)).toContain(VALUE);
    expect(await fileText(rig)).toContain('masking: off');
    expect(reveals(rig)).toHaveLength(1);
    await rig.stop();
  });

  it('is handed out only to a request that asks for the values, with an event for each, and stays otherwise', async () => {
    const { rig, id } = await started();
    const made = await madeWithValues(rig, id, body);
    for (const mask of [undefined, true]) {
      const refused = await rig.download(made.id, mask);
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toMatchObject({ error: { details: { reason: 'access-changed' } } });
      expect(refused.body).not.toContain(VALUE);
    }
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'ready' });
    for (const expected of [2, 3]) {
      const handed = await rig.download(made.id, false);
      expect(handed.statusCode).toBe(200);
      expect(handed.body).toContain(VALUE);
      expect(reveals(rig)).toHaveLength(expected);
    }
    await rig.stop();
  });

  it('is not handed out to a person who may no longer reveal, or when the event cannot be stored', async () => {
    let down = false;
    const { rig, person, id } = await started({ failAudit: (action) => down && action === 'sensitive.access' });
    const made = await madeWithValues(rig, id, body);
    down = true;
    const unrecorded = await rig.download(made.id, false);
    expect(unrecorded.statusCode).toBe(503);
    expect(unrecorded.body).not.toContain(VALUE);
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'ready' });
    down = false;
    person.viewSensitive = false;
    const revoked = await rig.download(made.id, false);
    expect(revoked.statusCode).toBe(403);
    expect(revoked.body).not.toContain(VALUE);
    await rig.stop();
  });

  it('reads nothing and keeps no file when the event cannot be stored', async () => {
    const { rig, id } = await started({ failAudit: (action) => action === 'sensitive.access' });
    const reads = rig.executor.calls.length;
    expect((await rig.create(id, body)).statusCode).toBe(503);
    expect(rig.executor.calls).toHaveLength(reads);
    expect(rig.store.exports.rows).toEqual([]);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });
});

describe('a picture export with values of a person who may reveal', () => {
  it('says nothing was masked, after an event of the reveal', async () => {
    const { rig, id } = await started();
    const response = await rig.create(id, view('png', { mask: false }));
    expect(pngExportSchema.parse(response.json()).header.lines.join('\n')).not.toContain('critical fields masked');
    expect(reveals(rig)).toHaveLength(1);
    await rig.stop();
  });
});

describe('a download of a file with values whose grant is withdrawn while its event is stored', () => {
  it('hands nothing out and keeps the file, which the next download judges and ends', async () => {
    const person = { version: 1, viewSensitive: true, withdraw: false };
    const now = () => ({ ...LOCAL_PRINCIPAL, ...grantedOn(person.viewSensitive), grantsVersion: person.version });
    const { rig, id } = await started({
      principals: { resolve: () => Promise.resolve(now()), current: () => Promise.resolve(now()), again: () => Promise.resolve(now()) },
      principal: undefined,
      failAudit: (action) => {
        if (person.withdraw && action === 'export.download') Object.assign(person, { viewSensitive: false, version: 2 });
        return false;
      },
    });
    const made = await madeWithValues(rig, id, view('json', { mask: false }));
    person.withdraw = true;
    const answer = await rig.download(made.id, false);
    expect(person.version, 'the event of the download was stored').toBe(2);
    expect(answer.statusCode, answer.body).toBe(403);
    expect(answer.json()).toMatchObject({ error: { details: { reason: 'access-changed' } } });
    expect(answer.body).not.toContain(VALUE);
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'ready' });
    person.withdraw = false;
    const next = await rig.download(made.id, false);
    expect(next.statusCode, next.body).toBe(403);
    expect(next.body).not.toContain(VALUE);
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'expired' });
    await rig.stop();
  });
});

describe.each([
  ['a person who may reveal and asks for nothing', true, {}],
  ['a person without the grant who asks for the values', false, { mask: false }],
])('an export of %s', (_name, viewSensitive, asked) => {
  it('is the masked file, downloads as before and writes no success event of a reveal', async () => {
    const { rig, person, id } = await started();
    person.viewSensitive = viewSensitive;
    const made = await madeWithValues(rig, id, view('json', asked));
    expect(await fileText(rig)).not.toContain(VALUE);
    expect(await fileText(rig)).toContain('fields masked');
    expect((await rig.download(made.id)).statusCode).toBe(200);
    expect(reveals(rig)).toEqual([]);
    await rig.stop();
  });
});

describe('two sources of one running application, to a person whose grant is on the first', () => {
  it('gives the values in the export and the download of that source only', async () => {
    // both sources may be read; only the values of the first may be shown
    const grants = [{ sourceId: 'demo', viewSensitive: true }, { sourceId: 'second', viewSensitive: false }];
    const { rig, id } = await started({ secondSource: true, principal: () => ({ ...grantedOn(true), grants }) });
    const other = await rig.open('second');
    const granted = await madeWithValues(rig, id, view('json', { mask: false }));
    const entities = ['W-1', 'W-2'].map((stableId) => ({ sourceId: 'second', entityType: 'widget', stableId }));
    const refused = await madeWithValues(rig, other.id, { kind: 'view', format: 'json', entities, mask: false });
    expect([await fileText(rig, 0), await fileText(rig, 1)].map((text) => text.includes(VALUE))).toEqual([true, false]);
    expect((await rig.download(granted.id, false)).body).toContain(VALUE);
    expect((await rig.download(refused.id, false)).body).not.toContain(VALUE);
    expect(reveals(rig).map((event) => event.sourceId)).toEqual(['demo', 'demo']);
    await rig.stop();
  });
});
