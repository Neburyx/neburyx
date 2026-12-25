import { rmSync } from 'node:fs';
import type { ExtensionRoute, ProfileExtension } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { memoryAppStore } from '../testing/app-store.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const mapping = parseMapping(fileOf(baseSource({ id: 'demo' })), 'neburyx.yaml');

const probe: ExtensionRoute = {
  method: 'GET',
  url: '/v1/probe',
  permission: 'principal',
  responseSchema: z.object({ configured: z.string(), gone: z.string(), version: z.string() }),
  handler: async (request) => ({ configured: request.sourceIdentity?.('demo') ?? 'absent', gone: request.sourceIdentity?.('removed') ?? 'absent', version: (await request.policyVersion?.('demo')) ?? 'absent' }),
};

describe('what an extension route binds a waiting item to, through the real mount', () => {
  it('names the configured source by its identity, a removed one by none, and the version of the access on it', async () => {
    const extension: ProfileExtension = { name: 'probe', routeGroups: [{ routes: [probe] }] };
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, extension, previewOn: true });
    const [source] = mapping.sources;
    if (source === undefined) throw new Error('the fixture has a source');
    expect((await app.inject({ url: '/v1/probe' })).json()).toEqual({ configured: identityHashOf(source), gone: '', version: 'none' });
    await app.close();
  });
});
