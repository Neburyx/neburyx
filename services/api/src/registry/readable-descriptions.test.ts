import { rmSync } from 'node:fs';
import { errorBodySchema, type PolicyProvider } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { AppError } from '../errors.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const mapping = mappingOf(sourceWith('alpha'), sourceWith('beta'));
const [alpha] = mapping.sources;
if (alpha === undefined) throw new Error('the fixture mapping has a source');
const ALPHA_TAG = `"${alpha.configHash}"`;

const ROUTES = [
  ['the profile', (sourceId: string) => `/v1/sources/${sourceId}/profile`],
  ['the template list', (sourceId: string) => `/v1/templates?sourceId=${sourceId}`],
] as const;

async function started(authorizeSource: PolicyProvider['authorizeSource']) {
  const recorded: unknown[] = [];
  const sink = { record: (event: unknown) => (recorded.push(event), Promise.resolve()) };
  const seams = { ...communitySeams(), policy: { authorizeSource }, audit: sink, readAudit: sink };
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: testSourceGate(mapping).gate, seams });
  const ask = (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers });
  /** What a caller can tell two answers apart by. */
  const seen = async (url: string, headers?: Record<string, string>) => {
    const response = await ask(url, headers);
    const { traceId: _traceId, ...body } = errorBodySchema.parse(response.json()).error;
    return { status: response.statusCode, body, cacheControl: response.headers['cache-control'], contentType: response.headers['content-type'], etag: response.headers['etag'] };
  };
  return { app, recorded, ask, seen };
}

const grants = (readable: ReadonlySet<string>): PolicyProvider['authorizeSource'] => async ({ sourceId }) => (readable.has(sourceId) ? { allowed: true } : { allowed: false, reason: 'no-grant' });

describe('the entity tag of a profile', () => {
  it('is answered 304 to a person who may read the source and sends it back, and not once they may not', async () => {
    const readable = new Set(['alpha']);
    const { app, ask } = await started((request) => grants(readable)(request));
    const url = '/v1/sources/alpha/profile';
    expect((await ask(url)).headers['etag']).toBe(ALPHA_TAG);
    expect((await ask(url, { 'if-none-match': ALPHA_TAG })).statusCode).toBe(304);
    readable.delete('alpha');
    const refused = await ask(url, { 'if-none-match': ALPHA_TAG });
    expect([refused.statusCode, refused.headers['etag']], 'the kept tag sent once access is gone').toEqual([404, undefined]);
    await app.close();
  });
});

describe.each(ROUTES)('%s of a source', (_name, url) => {
  it.each(['no-grant', 'policy-unavailable'])('answers a source refused as %s as it answers a source that does not exist, also to a caller that sends its entity tag, and records each refusal as denied', async (reason) => {
    const { app, recorded, seen } = await started(async () => ({ allowed: false, reason }));
    const headers = { 'if-none-match': ALPHA_TAG };
    const unknown = await seen(url('nowhere'));
    expect(unknown).toMatchObject({ status: 404, etag: undefined });
    expect(await seen(url('alpha'))).toEqual(unknown);
    expect(await seen(url('alpha'), headers)).toEqual(await seen(url('nowhere'), headers));
    expect(recorded).toEqual([expect.objectContaining({ result: 'denied' }), expect.objectContaining({ result: 'denied' }), expect.objectContaining({ result: 'denied' }), expect.objectContaining({ result: 'denied' })]);
    await app.close();
  });

  it('is answered once the person may read the source, and refused again once they may not', async () => {
    const readable = new Set<string>();
    const { app, ask } = await started((request) => grants(readable)(request));
    expect((await ask(url('alpha'))).statusCode).toBe(404);
    readable.add('alpha');
    expect((await ask(url('alpha'))).statusCode).toBe(200);
    expect((await ask(url('beta'))).statusCode).toBe(404);
    readable.delete('alpha');
    expect((await ask(url('alpha'))).statusCode).toBe(404);
    await app.close();
  });

  it.each([
    ['an error', new Error('the grants could not be read')],
    ['an error that names another answer', new AppError('NOT_FOUND')],
  ])('answers an internal error, with no entity tag, when the policy throws %s', async (_case, thrown: Error) => {
    const { app, seen } = await started(async () => {
      throw thrown;
    });
    expect(await seen(url('alpha'), { 'if-none-match': ALPHA_TAG })).toMatchObject({ status: 500, body: { code: 'INTERNAL_ERROR' }, etag: undefined });
    await app.close();
  });
});
