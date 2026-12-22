import { startDevNeo4j, stopAllStarted } from '@neburyx/test-neo4j';
import { afterAll, describe, expect, it } from 'vitest';
import { createSourceGate } from '../gate/source-gate.js';
import { degreeProbeItemSchema, DEGREE_PROBE_ID } from '../gate/templates/degree-probe.js';
import type { SystemRunner } from '../gate/types.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { recordLive } from '../testing/live-record.js';
import { judgePlan } from './degree-judge.js';
import { createSourceTester } from './tester.js';

// Run by hand, never in CI. It writes to the server (a database and a login of its own, dropped again), so it runs only with NBX_EE_ALLOW_WRITES `yes`.
const URI = process.env['NBX_EE_URI'];
const USER = process.env['NBX_EE_USER'];
const PASSWORD = process.env['NBX_EE_PASSWORD'];
const live = URI !== undefined && USER !== undefined && PASSWORD !== undefined && process.env['NBX_EE_ALLOW_WRITES'] === 'yes';

const SUPERNODE = 30_000;
const LABELS = ['NbxHub', 'NbxSmall', 'NbxLeaf'];
const entities = [
  { type: 'hub', label: 'NbxHub', stable_id: 'id' },
  { type: 'small', label: 'NbxSmall', stable_id: 'id' },
  { type: 'leaf', label: 'NbxLeaf', stable_id: 'id' },
];
const relationships = [
  { type: 'NBX_LINKED', from: 'hub', to: 'leaf' },
  { type: 'NBX_LINKED', from: 'small', to: 'leaf' },
];
const cheap = (entityType: string) => ({ entityType, result: 'cheap', basis: 'degree-operator', relationshipTypes: ['NBX_LINKED'] });

describe.skipIf(!live)('the degree probe against an Enterprise server', () => {
  const closes: (() => Promise<void>)[] = [];
  // the gate reports a read or a driver that did not close through its logger only, so what it warns is kept
  const warnings: object[] = [];
  // the hook also runs when a test ran out of time, and reports every clean-up that failed
  afterAll(async () => {
    const closed = await Promise.allSettled(closes.map((close) => close()));
    const stopped = await Promise.allSettled([stopAllStarted()]);
    const failures = [...closed, ...stopped].flatMap((result) => (result.status === 'rejected' ? [result.reason as unknown] : []));
    if (warnings.length > 0) failures.push(new Error(`the gate warned: ${JSON.stringify(warnings)}`));
    if (failures.length > 0) throw new AggregateError(failures, 'a cleanup step failed');
  }, 300_000);

  it('is cheap for the admin login with the same db hits on a small and a very high-degree node, and cheap for a login that can only read on the latter, and the source check reports it with the server version', async () => {
    const dev = await startDevNeo4j({ uri: URI ?? '', user: USER ?? '', password: PASSWORD ?? '' });
    const mappingFor = () =>
      mappingOf(sourceWith('live', { uri: dev.boltUri, database: dev.database, budgets: { timeout_ms: 10000, queue_wait_ms: 5000 }, entities, relationships, auth: { kind: 'basic', username_env: 'NBX_EE_U', password_env: 'NBX_EE_P' } }));
    const gateFor = (user: string, password: string) => {
      const mapping = mappingFor();
      const parts = createSourceGate({ mapping, env: { NBX_EE_U: user, NBX_EE_P: password }, seams: communitySeams(), logger: { warn: (fields) => void warnings.push(fields) } });
      closes.push(() => parts.close());
      return { mapping, parts };
    };
    const probe = async (runner: SystemRunner, entityType: string) => {
      const started = Date.now();
      const page = await runner.run({ traceId: 'tr-live', sourceId: 'live', templateId: DEGREE_PROBE_ID, params: { entityType, relationshipType: 'NBX_LINKED' }, limit: 1 });
      const operators = degreeProbeItemSchema.parse(page.items[0]).operators;
      return { operators, verdict: judgePlan(operators), elapsedMs: Date.now() - started };
    };
    const checkSource = (user: string, password: string) => {
      const { mapping, parts } = gateFor(user, password);
      return createSourceTester({ gate: parts.gate, mapping, store: memoryAppStore() }).run({ traceId: 'tr-live', principal: LOCAL_PRINCIPAL, sourceId: 'live' });
    };
    const data = async (query: string) => {
      const session = dev.admin.session({ database: dev.database });
      try {
        await session.run(query);
      } finally {
        await session.close();
      }
    };
    for (const label of LABELS) await data(`CREATE CONSTRAINT FOR (n:${label}) REQUIRE n.id IS UNIQUE`);
    await data(`CREATE (:NbxHub {id: 'h'}) WITH 1 AS one UNWIND range(1, ${SUPERNODE}) AS i MATCH (h:NbxHub) CREATE (h)-[:NBX_LINKED]->(:NbxLeaf {id: 'leaf' + i})`);
    await data(`CREATE (s:NbxSmall {id: 's'}) WITH s UNWIND range(1, 10) AS i MATCH (l:NbxLeaf {id: 'leaf' + i}) CREATE (s)-[:NBX_LINKED]->(l)`);
    const reader = await dev.createLogin('reader');

    const asAdmin = gateFor(dev.user, dev.password).parts.system;
    const found = {
      adminHub: await probe(asAdmin, 'hub'),
      adminSmall: await probe(asAdmin, 'small'),
      readerHub: await probe(gateFor(reader.user, reader.password).parts.system, 'hub'),
    };
    process.stderr.write(`degree probe on Enterprise ${dev.version}: ${JSON.stringify(found)}\n`);
    for (const result of Object.values(found)) {
      expect(result.verdict).toEqual({ result: 'cheap', basis: 'degree-operator' });
      expect(result.elapsedMs).toBeLessThan(10_000);
    }
    const hits = (operators: typeof found.adminHub.operators) => (operators ?? []).reduce((sum, operator) => sum + operator.dbHits, 0);
    expect(hits(found.adminHub.operators)).toBeGreaterThan(0);
    expect(hits(found.adminHub.operators)).toBe(hits(found.adminSmall.operators));

    const asAdminReport = await checkSource(dev.user, dev.password);
    const asReaderReport = await checkSource(reader.user, reader.password);
    for (const report of [asAdminReport, asReaderReport]) {
      expect(report.mappingChecks.status).toBe('pass');
      expect(report.degreeChecks).toMatchObject({ status: 'pass', foundOn: `Neo4j ${dev.version}`, warnings: [] });
      expect([...report.degreeChecks.types].sort((a, b) => a.entityType.localeCompare(b.entityType))).toEqual([cheap('hub'), cheap('leaf'), cheap('small')]);
      expect(report.readOnlyCheck).toBe('privileges-inspected');
    }
    expect(asAdminReport.loginCanWrite).toBe(true);
    expect(asReaderReport.loginCanWrite).toBe(false);
    recordLive({
      server: { version: dev.version, edition: asAdminReport.server?.edition },
      foundOn: asAdminReport.degreeChecks.foundOn,
      adminTypes: asAdminReport.degreeChecks.types.map(({ entityType, result, basis }) => ({ entityType, result, basis })),
      readingTypes: asReaderReport.degreeChecks.types.map(({ entityType, result, basis }) => ({ entityType, result, basis })),
    });
  }, 600_000);
});
