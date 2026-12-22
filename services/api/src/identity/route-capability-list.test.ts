import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_ENABLED_VARIABLE } from '@neburyx/contracts';
import { createEvidenceExtension } from '@neburyx/ee-evidence';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, registeredRoutesOf } from '../app.js';
import { createExportFileStore } from '../exports/store.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import type { RegisteredRoute } from '../permissions.js';
import { appOf, boot, PROVIDER, removeAgentBootFolders, withSource } from '../testing/agent-boot.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeAskFolder } from '../testing/ask-folder.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
const exportDirectory = mkdtempSync(join(tmpdir(), 'nbx-capability-list-'));
const mapping = parseMapping(fileOf(baseSource({ id: 'demo' })), 'neburyx.yaml');

/** Routes that change an investigation, or hand out an export or a pack, and declare no capability, each with why it need not. */
const REVIEWED: Readonly<Record<string, string>> = {
  'GET /v1/exports/:id/download': 'refused in the handler, after ownership, expiry and source checks, so that the file of a person who may not export is deleted with it',
  'POST /v1/investigations/:id/evidence-packs': 'the handler refuses every role but an Administrator and an Investigator before anything is read',
  'GET /v1/evidence-packs/:id/download': 'the handler refuses every role but an Administrator and an Investigator before the file is read',
  'POST /v1/investigations/:id/draft/ai-notes': 'an AI route: the handler refuses a Viewer',
  'POST /v1/investigations/:id/checked-lists': 'an AI route: saving a checked list is refused with the other AI routes',
};

/** A change of an investigation or its views, or a request that hands out a file. */
const writesOrHandsOut = ({ method, url }: RegisteredRoute): boolean => {
  if (!url.startsWith('/v1/investigations') && !url.startsWith('/v1/exports') && !url.startsWith('/v1/evidence-packs')) return false;
  return (method !== 'GET' && method !== 'HEAD') || url.includes('download');
};

const keyOf = (route: RegisteredRoute): string => `${route.method} ${route.url}`;
const unlisted = (routes: readonly RegisteredRoute[]): string[] => routes.filter((route) => writesOrHandsOut(route) && route.capability === undefined && REVIEWED[keyOf(route)] === undefined).map(keyOf);

let routes: RegisteredRoute[] = [];

beforeAll(async () => {
  const core = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: testSourceGate(mapping).gate, exportFiles: createExportFileStore(exportDirectory), extension: createEvidenceExtension(), previewOn: true });
  const ai = appOf(await boot({ ...PROVIDER, [AGENT_ENABLED_VARIABLE]: 'on', NEBURYX_CONFIG: withSource, NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo']) }, { appStore: memoryAppStore() }));
  routes = [...registeredRoutesOf(core), ...registeredRoutesOf(ai)];
  await core.close();
  await ai.close();
}, 60_000);

afterAll(() => {
  rmSync(webRoot, { recursive: true, force: true });
  rmSync(exportDirectory, { recursive: true, force: true });
  removeAgentBootFolders();
});

describe('what a route that changes an investigation or hands out a file needs', () => {
  it('is declared by the route, or the route is on the reviewed list with its reason', () => {
    expect(unlisted(routes)).toEqual([]);
  });

  it('names a route added with neither', () => {
    expect(unlisted([...routes, { method: 'POST', url: '/v1/investigations/:id/new-change', permission: 'principal' }, { method: 'GET', url: '/v1/exports/:id/other-download', permission: 'principal' }])).toEqual(['POST /v1/investigations/:id/new-change', 'GET /v1/exports/:id/other-download']);
  });

  it('keeps no reviewed route that no longer exists', () => {
    const registered = new Set(routes.map(keyOf));
    expect(Object.keys(REVIEWED).filter((key) => !registered.has(key))).toEqual([]);
  });

  it('asks Save of every change of an investigation and Export of an export', () => {
    const needs = new Map(routes.map((route) => [keyOf(route), route.capability?.needs]));
    expect(needs.get('POST /v1/investigations')).toBe('save');
    expect(needs.get('PUT /v1/investigations/:id/draft')).toBe('save');
    expect(needs.get('POST /v1/investigations/:id/views/:viewId/restore')).toBe('save');
    expect(needs.get('POST /v1/investigations/:id/exports')).toBe('export');
  });
});
