import { rmSync } from 'node:fs';
import { CAPABILITIES, type PolicyDecision } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { PolicyProvider, Principal } from '../seams/seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { declaredTypesIn } from './source-decision.js';
import { entityRows, plainNode } from '../testing/entity-fixtures.js';
import { TEST_REFERENCE_KEYS, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { withOnlineIndexes } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const mapping = parseMapping(
  fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }, { type: 'vault', label: 'Vault', stable_id: 'vaultId' }], relationships: [{ type: 'HOLDS', from: 'widget', to: 'vault' }] })),
  'neburyx.yaml',
);
const [demo] = mapping.sources;
if (demo === undefined) throw new Error('the fixture has a source');

/** What the signed-in person is allowed, changed by a test between two requests. */
interface Held {
  grants: number;
  masked: boolean;
  sensitive: boolean;
  reveal: boolean;
  hidden: string[];
}

const ME = '0192f000-0000-7000-8000-000000000009';
const initially = (): Held => ({ grants: 1, masked: false, sensitive: false, reveal: false, hidden: [] });

function policyOf(held: Held): PolicyProvider {
  const answer = (policyVersion: string, over: Partial<Extract<PolicyDecision, { allowed: true }>> = {}): PolicyDecision => ({ allowed: true, policyVersion, capabilities: [...CAPABILITIES], maskSensitive: false, sensitiveGrant: false, restrictedEntityTypes: [], restrictedRelationshipTypes: [], ...over });
  return {
    authorizeSource: async () => ({ allowed: true }),
    decidePerson: async () => answer(`investigator.g${held.grants}`),
    decideSource: async () => answer(`investigator.g${held.grants}.s${held.sensitive ? 1 : 0}.m${held.masked ? 1 : 0}`, { maskSensitive: held.masked, sensitiveGrant: held.sensitive, ...(held.reveal ? { mayReveal: true } : {}), restrictedEntityTypes: held.hidden }),
  };
}

const widget = plainNode(['Widget'], { widgetId: 'W-1' });
const declaredTypesOf = declaredTypesIn(mapping, TEST_REFERENCE_KEYS.ruleVersion);

async function started({ signedIn = true }: { readonly signedIn?: boolean } = {}) {
  const held = initially();
  const defaults = communitySeams();
  const person: Principal = { id: ME, displayName: 'A person', role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
  const seams = signedIn
    ? { ...defaults, policy: policyOf(held), principals: { resolve: async () => ({ ...person, grantsVersion: held.grants }) }, audit: { record: async () => undefined }, readAudit: { record: async () => undefined } }
    : { ...defaults, audit: { record: async () => undefined }, readAudit: { record: async () => undefined } };
  const executor = new TestExecutor(withOnlineIndexes(demo ?? (() => { throw new Error('no source'); })(), (call) => Promise.resolve(call.templateId === 'entity-load-many' ? { status: 'rows' as const, rows: [{ i: 0, n: widget, dup: false }] } : entityRows(widget))));
  const store = memoryAppStore();
  await store.syncSources(mapping.sources);
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, gate: testSourceGate(mapping, { executor, seams, declaredTypesOf }).gate, seams, declaredTypesOf });
  const answered = async (method: 'GET' | 'POST', url: string, payload?: object) => {
    const response = await app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });
    expect(response.statusCode, `${url}: ${response.body}`).toBeLessThan(300);
    return response.json() as { access?: string; reusable?: boolean; sources?: { access?: string }[]; investigation?: { id: string } };
  };
  const opened = () => answered('POST', '/v1/investigations', { sourceId: 'demo', entity: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }, caseRef: 'CASE-1' });
  /** The access each answer carries for the source, by the route that gave it. */
  const tags = async () => {
    const investigation = await opened();
    const read = await answered('GET', `/v1/investigations/${investigation.investigation?.id}`);
    return {
      me: (await answered('GET', '/v1/me')).sources?.[0]?.access,
      open: investigation.access,
      read: read.access,
      entity: (await answered('GET', '/v1/entities/demo/widget/W-1')).access,
      lookup: (await answered('POST', '/v1/entities/lookup', { sourceId: 'demo', ref: { entityType: 'widget', stableId: 'W-1' } })).access,
      refs: (await answered('POST', '/v1/graph/read-refs', { sourceId: 'demo', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], edges: [], aggregates: [], derived: [] })).access,
    };
  };
  return { app, held, answered, opened, tags };
}

describe('the access an answer was made under', () => {
  it('is one text on /v1/me, the investigation answers and the reads of entities and references', async () => {
    const { app, tags } = await started();
    const all = await tags();
    expect(all.me).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(new Set(Object.values(all))).toEqual(new Set([all.me]));
    await app.close();
  });

  it.each([
    ['their grants change', { grants: 2 }],
    ['the values come to be masked', { masked: true }],
    ['they may unmask', { sensitive: true, reveal: true }],
    ['a type is hidden from them', { hidden: ['vault'] }],
  ] satisfies [string, Partial<Held>][])('differs on every answer once %s', async (_name, change) => {
    const { app, held, tags } = await started();
    const before = await tags();
    Object.assign(held, change);
    const after = await tags();
    expect(new Set(Object.values(after))).toEqual(new Set([after.me]));
    expect(after.me).not.toBe(before.me);
    await app.close();
  });

  it('may be reused for an investigation only while no type is hidden', async () => {
    const { app, held, answered, opened } = await started();
    const first = await opened();
    expect(first.reusable).toBe(true);
    held.hidden = ['vault'];
    expect((await opened()).reusable).toBe(false);
    expect((await answered('GET', `/v1/investigations/${first.investigation?.id}`)).reusable).toBe(false);
    await app.close();
  });

  it('is on no answer of the Community edition', async () => {
    const { app, tags } = await started({ signedIn: false });
    expect(Object.values(await tags())).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
    await app.close();
  });
});
