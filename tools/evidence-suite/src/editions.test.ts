import { evidencePackStatusSchema, type EvidencePackStore } from '@neburyx/contracts';
import { createStubEvidencePackStore } from '@neburyx/ee-evidence/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { el, removeWebRoot, startSuite, type SuiteSetup } from './testing/rig.js';

afterAll(removeWebRoot);

const builds: readonly (readonly [string, SuiteSetup, string])[] = [
  ['no evidence code', { noExtension: true }, 'not-in-this-edition'],
  ['the extension and no setting', { unavailable: 'not-configured' }, 'not-configured'],
  ['the extension and no key', { unavailable: 'key-not-configured' }, 'key-not-configured'],
  ['the extension and no store', { unavailable: 'store-not-configured' }, 'store-not-configured'],
];

const PACK = 'pack-0001';
const routes = (investigationId: string) => [
  { name: 'capture', method: 'POST' as const, url: `/v1/investigations/${investigationId}/evidence-packs`, payload: JSON.stringify({ entities: [el('widget', 'W-1')] }) },
  { name: 'read', method: 'GET' as const, url: `/v1/evidence-packs/${PACK}` },
  { name: 'download', method: 'GET' as const, url: `/v1/evidence-packs/${PACK}/download` },
  { name: 'list', method: 'GET' as const, url: '/v1/evidence-packs' },
  { name: 'list of an investigation', method: 'GET' as const, url: `/v1/investigations/${investigationId}/evidence-packs` },
];
const send = (suite: Awaited<ReturnType<typeof startSuite>>, route: ReturnType<typeof routes>[number]) =>
  suite.rig.app.inject({ method: route.method, url: route.url, headers: { 'content-type': 'application/json', 'idempotency-key': 'suite-key-00000001-abc' }, ...('payload' in route ? { payload: route.payload } : {}) });

describe('a build that has no evidence packs', () => {
  it.each(builds)('says so on the status route and on every other route of the family, reads nothing and writes nothing: %s', async (_name, setup, reason) => {
    const suite = await startSuite(setup);
    const investigation = await suite.rig.open();
    const reads = suite.rig.executor.calls.length;
    const status = await suite.rig.app.inject({ url: '/v1/evidence-packs/status' });
    expect([status.statusCode, status.json()]).toEqual([200, { available: false, reason }]);
    expect(evidencePackStatusSchema.safeParse(status.json()).success).toBe(true);
    for (const route of routes(investigation.id)) {
      const answer = await send(suite, route);
      expect([route.name, answer.statusCode, (answer.json() as { error: { code: string; details: { reason: string } } }).error.code, (answer.json() as { error: { details: { reason: string } } }).error.details.reason]).toEqual([route.name, 503, 'EVIDENCE_UNAVAILABLE', reason]);
    }
    expect(suite.rig.executor.calls.length).toBe(reads);
    expect(suite.audits.filter((event) => event.action.startsWith('evidence.'))).toEqual([]);
    await suite.rig.stop();
  });
});

/** A store that counts the calls that reach it. */
function spyOver(inner: EvidencePackStore): { readonly store: EvidencePackStore; readonly calls: string[] } {
  const calls: string[] = [];
  const spy = <T extends (...args: never[]) => unknown>(name: string, method: T): T => ((...args: never[]) => { calls.push(name); return method(...args); }) as T;
  return {
    calls,
    store: {
      availability: () => inner.availability(),
      append: spy('append', inner.append.bind(inner)),
      read: spy('read', inner.read.bind(inner)),
      readRecord: spy('readRecord', inner.readRecord.bind(inner)),
      list: spy('list', inner.list.bind(inner)),
      recordFinding: spy('recordFinding', inner.recordFinding.bind(inner)),
      findings: spy('findings', inner.findings.bind(inner)),
    },
  };
}

describe('a configured build', () => {
  it('reaches the store behind the seam from every route of the family, and the status route says available', async () => {
    const { store, calls } = spyOver(createStubEvidencePackStore());
    const suite = await startSuite({ store });
    const { created, investigation } = await suite.captured({ entities: [el('widget', 'W-1')] });
    expect(calls).toContain('append');
    const status = await suite.rig.app.inject({ url: '/v1/evidence-packs/status' });
    expect(status.json()).toEqual({ available: true });
    const reached: Record<string, string[]> = {};
    for (const [name, url, expected] of [
      ['read', `/v1/evidence-packs/${created.packId}`, ['readRecord', 'read']],
      ['download', `/v1/evidence-packs/${created.packId}/download`, ['readRecord', 'read']],
      ['list', '/v1/evidence-packs', ['list']],
      ['list of an investigation', `/v1/investigations/${investigation.id}/evidence-packs`, ['list']],
    ] as const) {
      calls.length = 0;
      const answer = await suite.rig.app.inject({ url });
      expect([name, answer.statusCode]).toEqual([name, 200]);
      reached[name] = [...new Set(calls)];
      expect(expected.some((call) => calls.includes(call))).toBe(true);
    }
    expect(Object.keys(reached)).toHaveLength(4);
    await suite.rig.stop();
  });

  it('is told apart from an unavailable build by the spy: an unavailable build reaches no method of the store but availability', async () => {
    const { store, calls } = spyOver(createStubEvidencePackStore());
    const suite = await startSuite({ store, unavailable: 'key-not-configured' });
    const investigation = await suite.rig.open();
    for (const route of routes(investigation.id)) await send(suite, route);
    expect(calls).toEqual([]);
    await suite.rig.stop();
  });
});
