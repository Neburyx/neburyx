import { expect, it } from 'vitest';
import { adminSourcesResponseSchema, type SourceSummary } from '@neburyx/contracts';
import { mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { adminRow, safeConnection } from './admin-projection.js';
import { summariesOf } from './summary.js';

const marker = 'synthetic-private-marker';
const model = mappingOf(sourceWith('demo', { uri: 'neo4j+s://example.test:8450/ignored?extra=synthetic-private-marker#ignored' }));
const [configured] = model.sources;
if (configured === undefined) throw new Error('the fixture has a source');
const [base] = summariesOf([{ id: 'demo', alias: 'Example', state: 'connected', stateReason: null, synthetic: true, lastTestAt: '2027-01-01T01:00:00.000Z' }], model);
if (base === undefined) throw new Error('the source is listed');
const when = '2027-02-01T01:00:00.000Z';
const facts: NonNullable<SourceSummary['lastTest']> = { checkedAt: when, outcome: 'pass', server: { product: 'Neo4j Kernel', version: '5.26.1' }, versionSupported: true, readOnlyCheck: 'privileges-inspected', loginCanWrite: false, degreeStatus: 'not-run', degreeWarnings: [marker] };
const row = (change: Partial<SourceSummary['lastTest']> = {}) => adminRow({ ...base, stateReason: marker, lastTest: { ...facts, degreeWarnings: [marker], ...change } }, configured);

it('returns only counts from the authorized summary and never a whole mapping from the configuration', () => {
  const seen = { entityTypes: 1, relationshipTypes: 0, derivedRules: 0 };
  expect(adminRow({ ...base, mappingSummary: seen }, configured).mappingSummary).toEqual(seen);
  expect(adminRow(base, undefined).mappingSummary).toBeNull();
  expect(adminRow(base, { ...configured, id: 'different' }).connection).toBeNull();
});

it('allows only the host, effective port and TLS mode, never credentials, query text or paths', () => {
  expect(safeConnection(configured.uri)).toEqual({ host: 'example.test', port: 8450, tls: 'required' });
  expect(safeConnection('bolt://[::1]')).toEqual({ host: '[::1]', port: 7687, tls: 'off' });
  expect(safeConnection('bolt+ssc://example.test')).toMatchObject({ tls: 'self-signed' });
  for (const uri of ['bad:', 'http://example.test', 'bolt://bad%40host', 'bolt://127.0.0.1:0']) expect(safeConnection(uri)).toBeNull();
  const safe = adminRow({ ...base, stateReason: marker }, { ...configured, uri: 'bolt://synthetic-private-marker:never@graph.test:1150' });
  expect(safe.connection?.host).toBe('graph.test');
  expect(JSON.stringify(safe)).not.toContain(marker);
});

it('never serializes a stored failure reason, an environment value, an arbitrary report field or a foreign source', () => {
  const full = row();
  expect(JSON.stringify(full)).not.toContain(marker);
  expect(full.identity).toBe('service-principal');
  expect(full.secretReference).toBe('DEMO_PASSWORD');
  expect(full.lastCheck).toEqual({ at: when, version: '5.26.1', outcome: 'pass', verification: 'privileges-inspected' });
  expect(adminSourcesResponseSchema.safeParse({ items: [{ ...full, uri: marker }], nextCursor: null }).success).toBe(false);
  expect(adminRow({ ...base, mappingSummary: null }, configured)).toMatchObject({ mappingSummary: null, connection: null, secretReference: null, lastCheck: null, identity: null });
  expect(adminRow(base, configured).lastCheck).toBeNull();
});

it('keeps write capability, inconclusive inspection and failed attempts distinct', () => {
  expect(row({ outcome: 'fail', loginCanWrite: true }).lastCheck?.verification).toBe('writable');
  expect(row({ loginCanWrite: null }).lastCheck?.verification).toBe('unknown');
  expect(row({ readOnlyCheck: 'not-verified' }).lastCheck?.verification).toBe('unknown');
  expect(row({ readOnlyCheck: 'write-probe' }).lastCheck?.verification).toBe('write-probe');
  expect(row({ server: null, outcome: 'fail' }).lastCheck?.verification).toBe('unknown');
  expect(row({ versionSupported: false }).lastCheck?.verification).toBe('unknown');
  expect(row({ server: { product: marker, version: marker } }).lastCheck?.verification).toBe('unknown');
  expect(JSON.stringify(row({ server: { product: marker, version: marker } }))).not.toContain(marker);
});

it('uses the resolved limits, including operator pins, without changing a default or offering a price for an unavailable source', () => {
  const current = { ...configured, budgets: { ...configured.budgets, maxHops: 2, timeoutMs: 2025, maxPage: 42, heavyOpThreshold: 105 } };
  expect(adminRow(base, current, 0)).toMatchObject({ users: 0, limits: { maxHops: 2, timeoutMs: 2025, maxPage: 42, heavyOpThreshold: 105 } });
  expect(adminRow(base, configured, 3)).toMatchObject({ users: 3, limits: { maxPage: 50, timeoutMs: 5000 } });
  expect(adminRow(base, configured).users).toBeNull();
  expect(adminRow({ ...base, mappingSummary: null }, configured, 11)).toMatchObject({ users: null, limits: null });
});
