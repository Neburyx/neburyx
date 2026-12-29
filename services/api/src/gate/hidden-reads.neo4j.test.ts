import neo4j, { type Driver, type Session } from 'neo4j-driver';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { expectEveryCaseAsWithoutHidden, expectHiddenRelationshipTypeAsWithout, HIDDEN_READ_INDEXES, seed } from '../testing/hidden-read-scenario.js';
import { announceServerVersion, NEO4J_SERIES, runAll, startNeo4j, type RunningNeo4j } from '../testing/neo4j-server.js';

const READS_LIMIT_MS = 600_000;
let server: RunningNeo4j | undefined;
let writes: ReturnType<RunningNeo4j['admin']['session']> | undefined;
let driver: Driver | undefined;
let reads: Session | undefined;

const open = () => {
  if (reads === undefined || writes === undefined) throw new Error('there is no session');
  return [reads, writes] as const;
};

// the graph is written with the dev login; every statement of a case runs with a login that can only read
beforeAll(async () => {
  server = await startNeo4j();
  await announceServerVersion(server);
  writes = server.admin.session({ database: server.database });
  await seed(writes);
  for (const index of HIDDEN_READ_INDEXES) await writes.run(index);
  await writes.run('CALL db.awaitIndexes(300)');
  driver = neo4j.driver(server.boltUri, neo4j.auth.basic(server.reader.user, server.reader.password));
  reads = driver.session({ database: server.database });
}, 600_000);

afterAll(async () => {
  await runAll([() => reads?.close(), () => driver?.close(), () => writes?.close(), () => server?.stop()]);
});

describe(`the statements of a restricted person on ${NEO4J_SERIES}`, () => {
  it('answer for every case of the register, on the first page and after it, what the statements of today answer once the hidden records are gone', () => expectEveryCaseAsWithoutHidden(...open()), READS_LIMIT_MS);

  it('answer the same with and without the relationships of a type that is hidden on its own', () => expectHiddenRelationshipTypeAsWithout(...open()), READS_LIMIT_MS);
});
