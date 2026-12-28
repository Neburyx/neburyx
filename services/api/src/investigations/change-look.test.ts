import { readdirSync, rmSync } from 'node:fs';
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
  const person: { now: Principal; next?: Principal } = { now: STARTED };
  const again = (): Promise<Principal> => {
    const read = person.now;
    // what `next` holds is what the person is from the read after this one
    person.now = person.next ?? person.now;
    return Promise.resolve(read);
  };
  const rig = await startExportRig({ policy: createRolePolicy(), principals: { resolve: () => Promise.resolve({ ...STARTED }), again } });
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

  it('says nothing of what the investigation holds now in place of the refusal', async () => {
    const held = await started();
    const at = await held.state();
    expect((await held.send('POST', '/status', { expectedVersion: at.version, status: 'closed' })).statusCode).toBe(200);
    const closed = await held.state();
    held.person.now = CHANGED;
    const answer = await held.send('PUT', '', { expectedVersion: closed.version, title: 'Second title' });
    held.person.now = STARTED;
    expect([answer.statusCode, answer.json()]).toMatchObject([409, { error: { details: { reason: 'read-access-changed' } } }]);
    expect(answer.body).not.toContain('closed');
    // the person as they were is told the status, so the assertion above can fail
    expect((await held.send('PUT', '', { expectedVersion: closed.version, title: 'Second title' })).body).toContain('closed');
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

  it.each(CHANGES)('gives nothing of %s when access changed after the look ahead of the write, which stays made', async (_name, change) => {
    const held = await started();
    const before = await held.state();
    held.person.next = CHANGED;
    const answer = await change(held, before);
    delete held.person.next;
    held.person.now = STARTED;
    expect(answer.statusCode, answer.body).toBe(409);
    expect(answer.body).toContain('read-access-changed');
    expect(answer.body).not.toContain('"draft"');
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

/** The person changes once the store has been asked to write, as while its statement waits on a row another write holds. */
function changeWhileTheWriteWaits(held: Held): void {
  const store = held.rig.store as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const name of ['createInvestigation', 'renameInvestigation', 'saveDraft', 'changeInvestigationStatus', 'deleteInvestigation', 'restoreInvestigation', 'saveNamedView', 'renameNamedView', 'deleteNamedView', 'restoreNamedView']) {
    const write = store[name];
    if (write === undefined) throw new Error(`the store has no ${name}`);
    store[name] = (...args) => {
      held.person.now = CHANGED;
      return write(...args);
    };
  }
}

describe('a write that waited while the person’s access changed', () => {
  it.each(CHANGES)('keeps nothing of %s and records no outcome of it', async (_name, change) => {
    const held = await started();
    const before = await held.state();
    changeWhileTheWriteWaits(held);
    held.rig.events.length = 0;
    const answer = await change(held, before);
    held.person.now = STARTED;
    expect(answer.statusCode, answer.body).toBe(409);
    expect(answer.body).toContain('read-access-changed');
    expect(held.rig.events.filter((event) => event.result === 'success' || event.result === 'failed')).toEqual([]);
    expect(await held.state()).toEqual(before);
    await held.rig.stop();
  });

  it('keeps no investigation it was opening', async () => {
    const held = await started();
    const before = await held.list();
    changeWhileTheWriteWaits(held);
    const answer = await held.rig.app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: { sourceId: 'demo', entityType: 'widget', stableId: 'W-2' } } });
    held.person.now = STARTED;
    expect(answer.statusCode, answer.body).toBe(409);
    expect(await held.list()).toBe(before);
    await held.rig.stop();
  });

  it('leaves a deleted investigation deleted', async () => {
    const held = await started();
    const version = (await held.read()).investigation.version;
    const deleted = (await held.send('DELETE', '', undefined, version)).json() as { readonly version: number };
    changeWhileTheWriteWaits(held);
    const answer = await held.send('POST', '/restore', { expectedVersion: deleted.version });
    held.person.now = STARTED;
    expect(answer.statusCode, answer.body).toBe(409);
    expect((await held.send('GET', '')).statusCode).toBe(404);
    await held.rig.stop();
  });
});

describe('the download of an export by a person whose access changed while the request ran', () => {
  it('is refused as changed access, a file with no values among them, and the file is kept', async () => {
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
    expect(readdirSync(held.rig.directory)).toHaveLength(1);
    expect((await held.rig.download(file)).statusCode).toBe(200);
    await held.rig.stop();
  });
});

describe('a request sent again with its key by a person whose access changed', () => {
  const asked = { kind: 'view', format: 'json', entities: [el('widget', 'W-1')] };

  it('answers a stored answer as a source that is not there once the grant is gone, with one denied event of the replay', async () => {
    const held = await started();
    const { id } = await held.rig.open();
    const key = held.rig.newKey();
    expect((await held.rig.create(id, asked, key)).statusCode).toBeLessThan(300);
    held.person.now = { ...STARTED, grantsVersion: 2, grants: [] };
    held.rig.events.length = 0;
    const answer = await held.rig.create(id, asked, key);
    expect(answer.statusCode, answer.body).toBe(404);
    expect(held.rig.events.filter((event) => event.result === 'denied').map((event) => [event.action, event.sourceId])).toEqual([['request.replay', 'demo']]);
    await held.rig.stop();
  });

  it('runs the work again where the change was found at the commit, which kept nothing', async () => {
    const held = await started();
    const { id } = await held.rig.open();
    const key = held.rig.newKey();
    const complete = held.rig.store.completeExport.bind(held.rig.store);
    held.rig.store.completeExport = (...call) => {
      held.person.now = CHANGED;
      return complete(...call);
    };
    const refused = await held.rig.create(id, asked, key);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(readdirSync(held.rig.directory)).toEqual([]);
    held.rig.store.completeExport = complete;
    held.person.now = STARTED;
    const answer = await held.rig.create(id, asked, key);
    expect(answer.statusCode, answer.body).toBeLessThan(300);
    expect(readdirSync(held.rig.directory)).toHaveLength(1);
    await held.rig.stop();
  });

  it('is told of the change, and no second file is made, where the change was found after the file was kept', async () => {
    const held = await started();
    const { id } = await held.rig.open();
    const key = held.rig.newKey();
    const complete = held.rig.store.completeExport.bind(held.rig.store);
    held.rig.store.completeExport = async (...call) => {
      const done = await complete(...call);
      held.person.now = CHANGED;
      return done;
    };
    const refused = await held.rig.create(id, asked, key);
    expect(refused.statusCode, refused.body).toBe(409);
    held.person.now = STARTED;
    const answer = await held.rig.create(id, asked, key);
    expect([answer.statusCode, answer.json()], answer.body).toMatchObject([409, { error: { details: { reason: 'read-access-changed' } } }]);
    expect(readdirSync(held.rig.directory)).toHaveLength(1);
    await held.rig.stop();
  });
});

/** The application with one investigation, and one person the test can change, or fail to be read, while an export is being made. */
async function exporting() {
  const person = { now: STARTED, unread: false };
  const again = (): Promise<Principal> => (person.unread ? Promise.reject(new Error('the person cannot be read')) : Promise.resolve(person.now));
  const rig = await startExportRig({ policy: createRolePolicy(), principals: { resolve: () => Promise.resolve({ ...STARTED }), again } });
  const { id } = await rig.open();
  const key = rig.newKey();
  const create = () => rig.create(id, { kind: 'view', format: 'json', entities: [el('widget', 'W-1')] }, key);
  return { rig, person, create };
}

describe('an export whose person changes, or cannot be read, once the file is made', () => {
  it('withholds the answer when the change comes while the answer is being kept, and makes no second file', async () => {
    const held = await exporting();
    const finish = held.rig.store.finishIdempotent;
    held.rig.store.finishIdempotent = async (...kept) => {
      held.person.now = CHANGED;
      await finish(...kept);
    };
    const answer = await held.create();
    held.rig.store.finishIdempotent = finish;
    expect([answer.statusCode, answer.json()]).toMatchObject([409, { error: { details: { reason: 'read-access-changed' } } }]);
    expect(answer.body).not.toContain('neburyx-export-');
    held.person.now = STARTED;
    const retried = await held.create();
    expect([retried.statusCode, retried.json()]).toMatchObject([409, { error: { details: { reason: 'read-access-changed' } } }]);
    expect(held.rig.store.exports.rows).toHaveLength(1);
    await held.rig.stop();
  });

  it('keeps under the key the file that was made when the person cannot be read after it', async () => {
    const held = await exporting();
    const complete = held.rig.store.completeExport;
    held.rig.store.completeExport = async (...made) => {
      const done = await complete(...made);
      held.person.unread = true;
      return done;
    };
    expect((await held.create()).statusCode).toBe(500);
    held.rig.store.completeExport = complete;
    held.person.unread = false;
    const retried = await held.create();
    expect([retried.statusCode, retried.headers['idempotent-replay']]).toEqual([201, 'true']);
    expect(held.rig.store.exports.rows).toHaveLength(1);
    await held.rig.stop();
  });
});
