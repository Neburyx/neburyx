import { rmSync } from 'node:fs';
import { evidencePackStatusSchema, type EvidencePackStore, type ProfileExtension } from '@neburyx/contracts';
import pino from 'pino';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp, registeredRoutesOf } from '../app.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const storeSaying = (availability: EvidencePackStore['availability']): EvidencePackStore => ({ availability, append: () => Promise.reject(new Error('unused')), read: () => Promise.reject(new Error('unused')), readRecord: () => Promise.reject(new Error('unused')), list: () => Promise.reject(new Error('unused')), recordFinding: () => Promise.reject(new Error('unused')), findings: () => Promise.reject(new Error('unused')) });
const AVAILABLE = storeSaying(() => ({ available: true }));
const NOT_CONFIGURED = storeSaying(() => ({ available: false, reason: 'not-configured' }));

async function started(options: { seam?: EvidencePackStore; extension?: ProfileExtension } = {}) {
  return buildApp({
    webRoot,
    logger: pino({ level: 'silent' }),
    store: memoryAppStore(),
    ...(options.seam === undefined ? {} : { seams: { ...communitySeams(), evidencePacks: options.seam } }),
    ...(options.extension === undefined ? {} : { extension: options.extension, previewOn: true }),
  });
}
const statusOf = async (app: Awaited<ReturnType<typeof started>>) => app.inject({ url: '/v1/evidence-packs/status' });

describe('GET /v1/evidence-packs/status', () => {
  it('answers not-in-this-edition with the Community seams, declares the principal permission and answers the declared schema', async () => {
    const app = await started();
    const answer = await statusOf(app);
    expect([answer.statusCode, answer.json()]).toEqual([200, { available: false, reason: 'not-in-this-edition' }]);
    expect(evidencePackStatusSchema.safeParse(answer.json()).success).toBe(true);
    expect(registeredRoutesOf(app).find((route) => route.url === '/v1/evidence-packs/status')).toMatchObject({ method: 'GET', permission: 'principal' });
    await app.close();
  });

  it('answers what a seam given to the application says, available or with a reason', async () => {
    for (const [seam, expected] of [[AVAILABLE, { available: true }], [NOT_CONFIGURED, { available: false, reason: 'not-configured' }]] as const) {
      const app = await started({ seam });
      expect((await statusOf(app)).json()).toEqual(expected);
      await app.close();
    }
  });

  it('passes the public key id of an available store through, and nothing else', async () => {
    const keyId = 'ab'.repeat(32);
    const app = await started({ seam: storeSaying(() => ({ available: true, keyId })) });
    expect((await statusOf(app)).json()).toEqual({ available: true, keyId });
    await app.close();
  });

  it('uses the store of the extension when no seam is given, and a given seam wins over it', async () => {
    const extension: ProfileExtension = { name: 'probe', routeGroups: [], evidencePacks: () => AVAILABLE };
    const viaExtension = await started({ extension });
    expect((await statusOf(viaExtension)).json()).toEqual({ available: true });
    await viaExtension.close();
    const both = await started({ extension, seam: NOT_CONFIGURED });
    expect((await statusOf(both)).json()).toEqual({ available: false, reason: 'not-configured' });
    await both.close();
  });

  it('falls back to the default when the extension has no store yet', async () => {
    const app = await started({ extension: { name: 'probe', routeGroups: [], evidencePacks: () => undefined } });
    expect((await statusOf(app)).json()).toEqual({ available: false, reason: 'not-in-this-edition' });
    await app.close();
  });

  it('answers the normalized 500 with no detail when the seam throws or answers a malformed value', async () => {
    for (const seam of [storeSaying(() => { throw new Error('secret detail'); }), storeSaying(() => ({ available: false, reason: 'because' }) as never)]) {
      const app = await started({ seam });
      const answer = await statusOf(app);
      expect(answer.statusCode).toBe(500);
      expect(answer.body).not.toContain('secret detail');
      expect(answer.json().error.code).toBe('INTERNAL_ERROR');
      await app.close();
    }
  });
});
