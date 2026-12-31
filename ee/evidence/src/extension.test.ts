import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiSettings, ConfigureContext, StoreContext } from '@neburyx/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EVIDENCE_PACK_CAPTURE_BODY_LIMIT } from './capture-route.js';
import { createEvidenceExtension } from './extension.js';
import { buildSigned, input, testPrivateKeyPem } from './testing/pack-fixtures.js';

const KEY = 'NEBURYX_EVIDENCE_SIGNING_KEY_FILE';
const STORE = 'NEBURYX_EVIDENCE_STORE_DIR';
let root = '';
let keyFile = '';
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'evidence-extension-'));
  keyFile = join(root, 'key.pem');
  await writeFile(keyFile, testPrivateKeyPem, { mode: 0o600 });
  await chmod(keyFile, 0o600);
});
afterAll(() => rm(root, { recursive: true, force: true }));

const configure = (extension: ReturnType<typeof createEvidenceExtension>, env: Record<string, string>) => extension.configure?.({} as AiSettings, env, { sourceIds: [] } as ConfigureContext);

describe('the evidence extension', () => {
  it('sets a body limit on the capture route, which holds a picture, and on no other route', () => {
    const routes = createEvidenceExtension().routeGroups.flatMap((group) => group.routes);
    const limits = routes.filter((route) => route.bodyLimit !== undefined).map((route) => [route.method, route.url, route.bodyLimit]);
    expect(limits).toEqual([['POST', '/v1/investigations/:id/evidence-packs', EVIDENCE_PACK_CAPTURE_BODY_LIMIT]]);
    expect(routes.length).toBeGreaterThan(1);
    // the picture as base64 text (11,184,812 characters at most) plus the references around it, at most one MiB
    expect(EVIDENCE_PACK_CAPTURE_BODY_LIMIT).toBe(12 * 1_048_576);
    expect(EVIDENCE_PACK_CAPTURE_BODY_LIMIT).toBeGreaterThanOrEqual(11_184_812 + 1_048_576);
  });

  it('has the name, the one route group of the capture, read and download routes, the verify-pack command and the migrations folder', () => {
    const extension = createEvidenceExtension();
    expect([extension.name, extension.routeGroups.map((group) => group.routes.map((route) => `${route.method} ${route.url}`)), extension.commands?.map((command) => command.name)]).toEqual(['evidence', [['POST /v1/investigations/:id/evidence-packs', 'GET /v1/evidence-packs/:id', 'GET /v1/evidence-packs/:id/download', 'GET /v1/evidence-packs', 'GET /v1/investigations/:id/evidence-packs']], ['verify-pack']]);
    expect(extension.migrationsDirectory).toMatch(/ee\/migrations$/);
  });

  it('answers no store before configure, and a store that says why it is unavailable after configure with nothing set', async () => {
    const extension = createEvidenceExtension();
    expect(extension.evidencePacks?.()).toBeUndefined();
    expect(await configure(extension, {})).toEqual({ ok: true });
    const store = extension.evidencePacks?.();
    expect(store?.availability()).toEqual({ available: false, reason: 'not-configured' });
    await expect(store?.list({ limit: 1 })).rejects.toMatchObject({ reason: 'not-configured' });
    const keyOnly = createEvidenceExtension();
    await configure(keyOnly, { [KEY]: keyFile });
    expect(keyOnly.evidencePacks?.()?.availability()).toEqual({ available: false, reason: 'store-not-configured' });
  });

  it('turns a refused setting into a problem', async () => {
    const outcome = await configure(createEvidenceExtension(), { [KEY]: 'relative.pem' });
    expect(outcome?.ok === false && outcome.problems).toHaveLength(1);
  });

  it('opens the local store once both settings are good, and none otherwise, and closes its pool once', async () => {
    const extension = createEvidenceExtension();
    await configure(extension, { [KEY]: keyFile, [STORE]: root });
    expect(extension.evidencePacks?.()).toBeUndefined();
    const stores = extension.openStores?.({ databaseUrl: 'postgres://nobody@127.0.0.1:1/none', connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, onConnectionError: () => undefined } as StoreContext);
    const answer = extension.evidencePacks?.()?.availability();
    expect(answer).toEqual({ available: true, keyId: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(JSON.stringify(answer)).not.toMatch(/PRIVATE|BEGIN/);
    // the 6 characters a preview shows are those of the key id a pack made with this key records
    const { manifest } = await buildSigned(input());
    expect(answer?.available === true && answer.keyId?.slice(0, 6)).toBe(manifest.signingKeyId.slice(0, 6));
    await stores?.close();
    await stores?.close();
    const quiet = createEvidenceExtension();
    await configure(quiet, {});
    await expect(quiet.openStores?.({} as StoreContext).close()).resolves.toBeUndefined();
  });

  it('provides one daily purge task, which removes nothing and calls neither the audit nor the store when evidence is not ready or no period is set', async () => {
    const audit = { record: () => Promise.reject(new Error('the audit must not be called')) };
    const logger = { warn: () => undefined };
    const tasks = (extension: ReturnType<typeof createEvidenceExtension>) => extension.maintenanceTasks?.({ audit, logger, auditRetention: () => Promise.resolve({ days: 365, origin: 'default' }) }) ?? [];
    const extension = createEvidenceExtension();
    expect(tasks(extension).map((task) => [task.name, task.schedule])).toEqual([['purge-expired-evidence-packs', '53 3 * * *']]);
    await expect(Promise.all(tasks(extension).map((task) => task.run()))).resolves.toBeDefined();
    const unset = createEvidenceExtension();
    await configure(unset, { [KEY]: keyFile, [STORE]: root });
    const opened = unset.openStores?.({ databaseUrl: 'postgres://nobody@127.0.0.1:1/none', connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, onConnectionError: () => undefined } as StoreContext);
    try {
      await expect(Promise.all(tasks(unset).map((task) => task.run()))).resolves.toBeDefined();
    } finally {
      await opened?.close();
    }
    const notReady = createEvidenceExtension();
    await notReady.configure?.({} as AiSettings, {}, { sourceIds: [], retention: { evidencePacksDays: 30 } } as ConfigureContext);
    await expect(Promise.all(tasks(notReady).map((task) => task.run()))).resolves.toBeDefined();
  });
});
