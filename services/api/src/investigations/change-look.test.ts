import { rmSync } from 'node:fs';
import { investigationResponseSchema, saveViewResponseSchema, viewListResponseSchema } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it } from 'vitest';
import type { Principal } from '../seams/seams.js';
import { el, exportWebRoot, startExportRig } from '../testing/export-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const STARTED: Principal = { ...LOCAL_PRINCIPAL, role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
const CHANGED: Principal = { ...STARTED, grantsVersion: 2, grants: [...(STARTED.grants ?? []), { sourceId: 'other', viewSensitive: false }] };

/** The application with one investigation of `demo` and one named view of it, and one person the test can change between a request's arrival and its write. */
async function started() {
  const person: { now: Principal } = { now: STARTED };
  const rig = await startExportRig({ policy: createRolePolicy(), principals: { resolve: () => Promise.resolve(STARTED), current: () => Promise.resolve(person.now) } });
  const { id } = await rig.open();
  const url = `/v1/investigations/${id}`;
  const send = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload?: object, match?: number) =>
    rig.app.inject({ method, url: `${url}${path}`, ...(payload === undefined ? {} : { payload }), headers: match === undefined ? {} : { 'if-match': `"${match}"` } });
  const read = async () => investigationResponseSchema.parse((await send('GET', '')).json());
  const views = async () => viewListResponseSchema.parse((await send('GET', '/views')).json()).items;
  const saved = await send('POST', '/views', { name: 'First', notes: '' }, (await read()).draft.version);
  const list = async () => ((await rig.app.inject({ method: 'GET', url: '/v1/investigations' })).json() as { readonly items: readonly { readonly id: string }[] }).items.length;
  const { draft, basis } = await read();
  const draftBody = { layout: draft.layout, queryContext: draft.queryContext, notes: 'A note', ...(basis === undefined ? {} : { basis }) };
  const view = saveViewResponseSchema.parse(saved.json()).view;
  const state = async () => {
    const { investigation, draft } = await read();
    return { title: investigation.title, version: investigation.version, status: investigation.status, draft: draft.version, views: (await views()).map((item) => ({ id: item.id, name: item.name, version: item.version })) };
  };
  return { rig, person, send, read, state, view, list, draftBody };
}
type Held = Awaited<ReturnType<typeof started>>;
type Versions = Awaited<ReturnType<Held['state']>>;

/** Each change takes the versions read before it, so that it makes no read of its own. */
const CHANGES: readonly (readonly [string, (held: Held, at: Versions) => ReturnType<Held['send']>])[] = [
  ['a rename', (held, at) => held.send('PUT', '', { expectedVersion: at.version, title: 'Second title' })],
  ['a draft saved', (held, at) => held.send('PUT', '/draft', held.draftBody, at.draft)],
  ['a change of status', (held, at) => held.send('POST', '/status', { expectedVersion: at.version, status: 'closed' })],
  ['a delete', (held, at) => held.send('DELETE', '', undefined, at.version)],
  ['a view saved', (held, at) => held.send('POST', '/views', { name: 'Second', notes: '' }, at.draft)],
  ['a view renamed', (held) => held.send('PUT', `/views/${held.view.id}`, { name: 'Renamed' }, held.view.version)],
  ['a view deleted', (held) => held.send('POST', `/views/${held.view.id}/delete`, {}, held.view.version)],
  ['a view restored', (held, at) => held.send('POST', `/views/${held.view.id}/restore`, undefined, at.draft)],
];

describe('a change to an investigation by a person whose access changed while the request ran', () => {
  it.each(CHANGES)('refuses %s and changes nothing', async (_name, change) => {
    const held = await started();
    const before = await held.state();
    // the request arrives with what the person had, and the look ahead of the write finds it changed
    held.person.now = CHANGED;
    held.rig.events.length = 0;
    const answer = await change(held, before);
    held.person.now = STARTED;
    expect(answer.statusCode, answer.body).toBe(409);
    expect(answer.body).toContain('read-access-changed');
    expect(held.rig.events.filter((event) => event.result === 'success')).toEqual([]);
    expect(await held.state()).toEqual(before);
    await held.rig.stop();
  });

  it.each(CHANGES)('makes %s while nothing changed, so the refusal above can fail', async (_name, change) => {
    const held = await started();
    const before = await held.state();
    const answer = await change(held, before);
    expect(answer.statusCode, answer.body).toBeLessThan(300);
    const after = await held.send('GET', '');
    expect(after.statusCode === 404 || JSON.stringify(await held.state()) !== JSON.stringify(before)).toBe(true);
    await held.rig.stop();
  });

  it('refuses to open a new investigation and keeps none', async () => {
    const held = await started();
    const before = await held.list();
    const open = () => held.rig.app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: { sourceId: 'demo', entityType: 'widget', stableId: 'W-2' } } });
    held.person.now = CHANGED;
    const answer = await open();
    held.person.now = STARTED;
    expect(answer.statusCode, answer.body).toBe(409);
    expect(await held.list()).toBe(before);
    expect((await open()).statusCode).toBeLessThan(300);
    expect(await held.list()).toBe(before + 1);
    await held.rig.stop();
  });

  it('refuses the restore of a deleted investigation and leaves it deleted', async () => {
    const held = await started();
    const version = (await held.read()).investigation.version;
    const deleted = (await held.send('DELETE', '', undefined, version)).json() as { readonly version: number };
    held.person.now = CHANGED;
    const answer = await held.send('POST', '/restore', { expectedVersion: deleted.version });
    held.person.now = STARTED;
    expect(answer.statusCode, answer.body).toBe(409);
    expect((await held.send('GET', '')).statusCode).toBe(404);
    expect((await held.send('POST', '/restore', { expectedVersion: deleted.version })).statusCode).toBe(200);
    await held.rig.stop();
  });
});

describe('the download of an export by a person whose access changed while the request ran', () => {
  it('is refused as changed access, a file with no values among them, and the file is not handed out later', async () => {
    const held = await started();
    const { id } = await held.rig.open();
    const made = await held.rig.create(id, { kind: 'view', format: 'json', entities: [el('widget', 'W-1')] });
    const { id: file } = made.json() as { readonly id: string };
    expect((await held.rig.download(file)).statusCode, made.body).toBe(200);

    held.person.now = CHANGED;
    const refused = await held.rig.download(file);
    held.person.now = STARTED;
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
    expect(refused.headers['content-disposition']).toBeUndefined();
    expect((await held.rig.download(file)).statusCode).toBeGreaterThanOrEqual(400);
    await held.rig.stop();
  });
});
