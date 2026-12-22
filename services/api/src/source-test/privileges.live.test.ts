import { startDevNeo4j } from '@neburyx/test-neo4j';
import { describe, expect, it } from 'vitest';
import { createSourceGate } from '../gate/source-gate.js';
import { communitySeams } from '../seams/community-seams.js';
import { mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { recordLive } from '../testing/live-record.js';
import { createSourceTester } from './tester.js';
import { memoryAppStore } from '../testing/app-store.js';

// A check by hand against a server you run yourself, for the part a container cannot show: an Enterprise server lists privileges. It is skipped unless the three
// variables are set and NBX_EE_ALLOW_LIVE is `yes`, so that a run of the unit tests with the variables of the Neo4j tests in the environment never reaches the server.
// The first case reads only. The second makes a database and two logins of its own (`packages/test-neo4j`) and needs NBX_EE_ALLOW_WRITES `yes` as well.
// It is not part of any CI job, and `pnpm test:neo4j` does not run it.
const URI = process.env['NBX_EE_URI'];
const USER = process.env['NBX_EE_USER'];
const PASSWORD = process.env['NBX_EE_PASSWORD'];
const DATABASE = process.env['NBX_EE_DATABASE'] ?? 'neo4j';
const live = URI !== undefined && USER !== undefined && PASSWORD !== undefined && process.env['NBX_EE_ALLOW_LIVE'] === 'yes';
const writes = live && process.env['NBX_EE_ALLOW_WRITES'] === 'yes';

async function checkSource(uri: string, database: string, user: string, password: string) {
  const mapping = mappingOf(sourceWith('live', { uri, database, budgets: { timeout_ms: 10000, queue_wait_ms: 5000 }, auth: { kind: 'basic', username_env: 'NBX_EE_U', password_env: 'NBX_EE_P' } }));
  const warnings: object[] = [];
  const parts = createSourceGate({ mapping, env: { NBX_EE_U: user, NBX_EE_P: password }, seams: communitySeams(), logger: { warn: (fields) => void warnings.push(fields) } });
  try {
    const report = await createSourceTester({ gate: parts.gate, mapping, store: memoryAppStore() }).run({ traceId: 'tr-live', principal: LOCAL_PRINCIPAL, sourceId: 'live' });
    return { report, warnings };
  } finally {
    await parts.close();
  }
}

describe.skipIf(!live)('the privileges read against an Enterprise server', () => {
  it('lists the privileges of the login in a read transaction on the source database, and the report says they were inspected', async () => {
    const { report, warnings } = await checkSource(URI ?? '', DATABASE, USER ?? '', PASSWORD ?? '');
    expect(report.server?.edition).toBe('enterprise');
    expect(warnings).toEqual([]);
    expect(report.readOnlyCheck).toBe('privileges-inspected');
    expect(typeof report.loginCanWrite).toBe('boolean');
  }, 60_000);
});

describe.skipIf(!writes)('the read-only verdict for logins made on an Enterprise server', () => {
  it('is that a login that can only read cannot write, and one that can write can', async () => {
    const dev = await startDevNeo4j({ uri: URI ?? '', user: USER ?? '', password: PASSWORD ?? '' });
    try {
      const reader = await dev.createLogin('reader');
      const writer = await dev.createLogin('writer');
      const reading = await checkSource(dev.boltUri, dev.database, reader.user, reader.password);
      const writing = await checkSource(dev.boltUri, dev.database, writer.user, writer.password);

      for (const { report, warnings } of [reading, writing]) {
        expect(report.server).toMatchObject({ edition: 'enterprise', version: dev.version });
        expect(warnings).toEqual([]);
        expect(report.readOnlyCheck).toBe('privileges-inspected');
      }
      expect(reading.report.loginCanWrite).toBe(false);
      expect(writing.report.loginCanWrite).toBe(true);
      recordLive({
        server: { version: dev.version, edition: reading.report.server?.edition },
        readingLogin: { readOnlyCheck: reading.report.readOnlyCheck, loginCanWrite: reading.report.loginCanWrite },
        writingLogin: { readOnlyCheck: writing.report.readOnlyCheck, loginCanWrite: writing.report.loginCanWrite },
      });
    } finally {
      await dev.stop();
    }
  }, 600_000);
});
