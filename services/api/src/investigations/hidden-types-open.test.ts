import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { linkCheckResponseSchema, type ProfileExtension } from '@neburyx/contracts';
import { createIdentityExtension } from '@neburyx/ee-auth';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryAppStore, type MemoryAppStore } from '../testing/app-store.js';
import { plainNode } from '../testing/entity-fixtures.js';
import { TEST_REFERENCE_KEYS, TestExecutor } from '../testing/gate.js';
import { makeToken } from '../reference/token.js';
import type { MappingModel } from '../mapping/model.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { firstSource } from '../testing/mapping.js';
import { queuedAudit } from '../testing/queued-audit.js';
import { withOnlineIndexes } from '../testing/search-fixtures.js';
import { signatureOf } from '../testing/signed-link.js';
import { testSourceGate } from '../testing/source-gate.js';
import { TOTP_ENVIRONMENT, TOTP_KEY_ENV } from '../testing/totp-key.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const mapping = hiddenMapping();
const ME = LOCAL_IDENTITY.principal.id;
const LINK_VARIABLE = 'NEBURYX_TEST_LINK_SECRET';
const LINK_SECRET = randomBytes(32);

/** The sign-in code's check of a link, set up with a secret and no database: who a request is from comes from the seams. */
async function linkCheck(): Promise<ProfileExtension> {
  const identity = createIdentityExtension();
  const signIn = { mode: 'user_based', publicOrigin: 'https://nbx.example', totpKeyEnv: TOTP_KEY_ENV, links: { secretEnv: LINK_VARIABLE, requireSignature: false } } as const;
  const outcome = await identity.configure?.({}, { ...TOTP_ENVIRONMENT, [LINK_VARIABLE]: LINK_SECRET.toString('base64') }, { sourceIds: ['demo'], signIn });
  expect(outcome).toMatchObject({ ok: true });
  return identity;
}

/** The app under a policy that hides `hidden` from the signed-in person. The source answers a person only while the statement does not refuse the label one of its nodes carries. */
async function started(hidden: Hidden, store: MemoryAppStore = memoryAppStore(), nodeLabels: readonly string[] = ['Person'], configured: MappingModel = mapping, identity?: ProfileExtension) {
  const node = plainNode(nodeLabels, { id: 'p1' });
  const executor = new TestExecutor(
    withOnlineIndexes(firstSource(configured), (call) => Promise.resolve({ status: 'rows', rows: nodeLabels.some((label) => call.cypher.includes(`NOT n:\`${label}\``)) ? [] : [{ n: node }] })),
  );
  const events: AuditEvent[] = [];
  const sink = { record: async (event: AuditEvent) => void events.push(event) };
  const seams = { ...communitySeams(), policy: restrictingPolicy({ [ME]: hidden }), audit: queuedAudit(sink).audit, readAudit: sink };
  const app = await buildApp({ webRoot, ...(identity === undefined ? {} : { identity }), logger: createLogger({ write: () => undefined }), store, mapping: configured, seams, declaredTypesOf: DECLARED, referenceKeys: TEST_REFERENCE_KEYS, gate: testSourceGate(configured, { executor, seams, declaredTypesOf: DECLARED, referenceKeys: TEST_REFERENCE_KEYS }).gate });
  const open = (entityType: string, stableId: string, caseRef?: string) => app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: { sourceId: 'demo', entityType, stableId }, ...(caseRef === undefined ? {} : { caseRef }) } });
  const send = (entity: object) => app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: { sourceId: 'demo', ...entity } } });
  return { app, store, executor, events, open, send };
}

describe('opening a link to something hidden', () => {
  it.each(['vault', 'member'])('answers NOT_FOUND for the hidden type %s, reads nothing and makes no investigation', async (entityType) => {
    const { app, store, executor, open } = await started({ entityTypes: ['vault', 'member'] });
    const answer = await open(entityType, 'v1', 'CASE-7');
    expect(answer.statusCode).toBe(404);
    expect(answer.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect(store.investigations).toEqual([]);
    expect(executor.calls).toEqual([]);
    await app.close();
  });

  it('answers NOT_FOUND for a hidden type keyed by a personal value, by its token or by the value', async () => {
    const keyed = hiddenMapping({ entities: [{ type: 'person', label: 'Person', stable_id: 'id' }, { type: 'member', label: 'Person', stable_id: 'memberId' }, { type: 'item', label: 'Item', stable_id: 'id' }, { type: 'vault', label: 'Vault', stable_id: 'id', pii: [{ property: 'id', class: 'phone' }] }], style_rules: [] });
    const { app, store, executor, send } = await started({ entityTypes: ['vault'] }, memoryAppStore(), ['Vault'], keyed);
    const token = makeToken(TEST_REFERENCE_KEYS, { sourceId: 'demo', entityType: 'vault' }, '+1-212-555-0100');
    for (const entity of [{ entityType: 'vault', stableId: token }, { entityType: 'vault', value: '+1-212-555-0100' }]) expect((await send(entity)).statusCode).toBe(404);
    expect(store.investigations).toEqual([]);
    expect(executor.calls).toEqual([]);
    await app.close();
  });

  it('does not reuse an investigation made before the type was hidden', async () => {
    const store = memoryAppStore();
    const before = await started({}, store, ['Vault']);
    expect((await before.open('vault', 'p1', 'CASE-7')).statusCode).toBe(201);
    await before.app.close();
    const after = await started({ entityTypes: ['vault'] }, store, ['Vault']);
    expect((await after.open('vault', 'p1', 'CASE-7')).statusCode).toBe(404);
    expect(store.investigations).toHaveLength(1);
    await after.app.close();
  });

  it('answers NOT_FOUND for a visible type whose node has a hidden label, when it would create and when it would reuse', async () => {
    const store = memoryAppStore();
    const before = await started({}, store, ['Person', 'Vault']);
    expect((await before.open('person', 'p1', 'CASE-7')).statusCode).toBe(201);
    await before.app.close();
    const after = await started({ entityTypes: ['vault'] }, store, ['Person', 'Vault']);
    expect((await after.open('person', 'p1', 'CASE-7')).statusCode).toBe(404);
    expect((await after.open('person', 'p1', 'CASE-8')).statusCode).toBe(404);
    expect(store.investigations).toHaveLength(1);
    await after.app.close();
  });

  it('answers NOT_FOUND for a hidden type whose investigation is of a source that now points elsewhere, where no read could refuse it', async () => {
    const store = memoryAppStore();
    const before = await started({}, store, ['Vault']);
    expect((await before.open('vault', 'p1', 'CASE-7')).statusCode).toBe(201);
    await before.app.close();
    for (const row of store.investigations.splice(0)) store.investigations.push({ ...row, sourceIdentityHash: 'another-database' });
    const after = await started({ entityTypes: ['vault'] }, store, ['Vault']);
    expect((await after.open('vault', 'p1', 'CASE-7')).statusCode).toBe(404);
    expect(after.executor.calls).toEqual([]);
    expect(after.events.filter((event) => event.action === 'entity.load')).toMatchObject([{ result: 'denied', sourceId: 'demo' }]);
    await after.app.close();
  });

  it('answers the open of a type hidden since a link was accepted as an unknown entity, with no read and a denied event, for a signed link and a plain one', async () => {
    const hiddenTypes: string[] = [];
    const { app, executor, events, open } = await started({ entityTypes: hiddenTypes }, memoryAppStore(), ['Person'], mapping, await linkCheck());
    const parts = { sourceId: 'demo', entityType: 'person', stableId: 'p1', expires: String(Math.floor(Date.now() / 1000) + 3600) };
    const accepted = async (link: object) => linkCheckResponseSchema.parse((await app.inject({ method: 'POST', url: '/v1/auth/links/verify', payload: link })).json()).outcome;
    const signed = { ...parts, signature: signatureOf(parts, LINK_SECRET) };
    expect(await accepted(signed)).toBe('accepted');
    expect((await open('person', 'p1')).statusCode).toBe(201);
    hiddenTypes.push('person');
    const answered = (answer: Awaited<ReturnType<typeof open>>) => {
      const { error } = answer.json<{ error?: { code: string; message: string } }>();
      return [answer.statusCode, error?.code, error?.message];
    };
    const unknown = answered(await app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'unconfigured', entity: { sourceId: 'unconfigured', entityType: 'person', stableId: 'p1' } } }));
    const readBefore = executor.calls.length;
    for (const link of [signed, {}]) {
      expect(await accepted(link)).toBe('accepted');
      events.length = 0;
      expect(answered(await open('person', 'p1'))).toEqual([404, 'NOT_FOUND', unknown[2]]);
      const loads = events.filter((event) => event.action === 'entity.load');
      expect(loads).toMatchObject([{ result: 'denied', sourceId: 'demo' }]);
      expect(loads[0]).not.toHaveProperty('resourceRef');
    }
    expect(executor.calls).toHaveLength(readBefore);
    await app.close();
  });

  it('opens as today for a person nothing is hidden from', async () => {
    const { app, store, open } = await started({});
    expect((await open('person', 'p1')).statusCode).toBe(201);
    expect(store.investigations).toHaveLength(1);
    await app.close();
  });
});
