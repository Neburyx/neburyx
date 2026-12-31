import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createExportFileStore } from '../exports/store.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, ruleDigestForTest } from '../testing/hidden-types-fixtures.js';
import { PROVED, sessionGuard } from '../testing/session-guard.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { KEPT_REFUSALS } from './view-rules.js';

const HEADERS = { ...PROVED, host: 'localhost:80', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' };
const ID = '0192f000-0000-7000-8000-0000000000e1';
/** A type the source declares and one nobody does. */
const NAMES = ['vault', 'spaceship'] as const;

interface Request {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly body?: object;
}

interface Case {
  readonly role: Principal['role'];
  readonly granted: boolean;
  /** A request that names a type wherever the route takes one, and in a parameter it does not take where it takes none. */
  readonly naming: (name: string) => Request;
  /** The request without the name, where the route refuses a parameter it does not take before it records anything. */
  readonly plain?: Request;
}

const ref = (entityType: string) => ({ sourceId: 'demo', entityType, stableId: 'x1' });
const opening = (name: string): Request => ({ method: 'POST', url: '/v1/investigations', body: { sourceId: 'demo', entity: ref(name) } });
const asked = (url: string, separator: '?' | '&') => ({ naming: (name: string): Request => ({ method: 'GET', url: `${url}${separator}entityType=${name}` }), plain: { method: 'GET', url } as const });

const CASES: Readonly<Record<string, Case>> = {
  'access.denied': { role: 'viewer', granted: true, naming: opening },
  'investigation.open': { role: 'investigator', granted: false, ...asked(`/v1/investigations/${ID}`, '?') },
  'investigation.open.oversight': { role: 'administrator', granted: false, ...asked(`/v1/investigations/${ID}/oversight`, '?') },
  'export.download': { role: 'investigator', granted: false, ...asked(`/v1/exports/${ID}/download`, '?') },
  'source.profile': { role: 'investigator', granted: false, ...asked('/v1/sources/demo/profile', '?') },
  'template.list': { role: 'investigator', granted: false, ...asked('/v1/templates?sourceId=demo', '&') },
  'lookup.destinations': { role: 'investigator', granted: false, ...asked('/v1/lookup/destinations?sourceId=demo', '&') },
  'export.create': { role: 'viewer', granted: true, naming: (name) => ({ method: 'POST', url: `/v1/investigations/${ID}/exports`, body: { kind: 'view', format: 'json', entities: [ref(name)] } }) },
  'lookup.prepare': { role: 'viewer', granted: true, naming: (name) => ({ method: 'POST', url: '/v1/lookup/prepare', body: { investigationId: ID, destinationId: 'registry', ref: { entityType: name, stableId: 'x1' } } }) },
  'lookup.send': { role: 'viewer', granted: true, naming: (name) => ({ method: 'POST', url: '/v1/lookup/send', body: { approvalToken: name } }) },
};

/** The events the request leaves, without what differs from one request to the next. */
async function eventsOf({ role, granted }: Case, request: Request): Promise<Omit<AuditEvent, 'traceId'>[]> {
  const webRoot = makeWebRoot();
  const mapping = hiddenMapping({ uri: 'neo4j+s://graph.example.test:7687' }, { mode: 'user_based' });
  const store = memoryStoreWith({ sources: [] });
  await store.syncSources(mapping.sources);
  const files = mkdtempSync(join(tmpdir(), 'view-refusals-'));
  const events: Omit<AuditEvent, 'traceId'>[] = [];
  const sink = { record: async ({ traceId: _, ...event }: AuditEvent) => void events.push(event) };
  const seams = communitySeams();
  const principal: Principal = { ...LOCAL_IDENTITY.principal, id: '0192f000-0000-7000-8000-000000000009', role, grantsVersion: 1, grants: granted ? [{ sourceId: 'demo', viewSensitive: false }] : [] };
  const app = await buildApp({
    ...sessionGuard(),
    // mounts the routes that read a source; every request here is refused before one does
    gate: testSourceGate(mapping).gate,
    store: { ...store, readInvestigationSourceId: () => Promise.resolve('demo'), readOversightTarget: () => Promise.resolve({ ownerId: '0192f000-0000-7000-8000-00000000000a', sourceId: 'demo' }) },
    exportFiles: createExportFileStore(files),
    mapping,
    webRoot,
    logger: createLogger({ write: () => undefined }),
    declaredTypesOf: (id) => ({ ...DECLARED(id), ruleDigestOf: ruleDigestForTest, confirmRules: () => Promise.resolve() }),
    seams: { ...seams, principals: { resolve: async () => principal, current: async () => principal, again: async () => principal }, policy: createRolePolicy(), audit: sink, readAudit: sink },
  });
  try {
    await app.inject({ method: request.method, url: request.url, headers: { ...HEADERS, 'idempotency-key': ID }, ...(request.body === undefined ? {} : { payload: request.body }) });
    return events;
  } finally {
    await app.close();
    rmSync(webRoot, { recursive: true, force: true });
    rmSync(files, { recursive: true, force: true });
  }
}

describe('the refused and denied events kept on a source with something hidden', () => {
  it('each has a case here', () => {
    expect(Object.keys(KEPT_REFUSALS).sort()).toEqual(Object.keys(CASES).sort());
  });

  it.each(Object.entries(KEPT_REFUSALS))('%s leaves the same events for a hidden name and an undeclared one', async (action, detail) => {
    const found = CASES[action];
    if (found === undefined) throw new Error(`no case for ${action}`);
    const [hidden, undeclared] = await Promise.all(NAMES.map((name) => eventsOf(found, found.naming(name))));
    expect(hidden).toEqual(undeclared);
    const written = found.plain === undefined ? hidden : await eventsOf(found, found.plain);
    // the download of a file there is none of writes nothing; `export-routes.test.ts` holds what a refused download writes
    if (action !== 'export.download') expect(written).toMatchObject([{ action, result: 'denied', ...(Object.keys(detail).length === 0 ? {} : { detail }) }]);
  });
});
