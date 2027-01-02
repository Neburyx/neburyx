import dns from 'node:dns';
import { createServer, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSourceGate } from '../../../services/api/src/gate/source-gate.js';
import { marked } from '../../../services/api/src/testing/audit-markers.js';
import { setRole } from '../../../services/api/src/testing/console-furnish.js';
import { neo4jDriverFactory } from '../../../services/api/src/sources/driver.js';
import type { Sent } from '../../../services/api/src/testing/installation.js';
import { secretsIn, surfacesOf, type Surface } from './console-secrets.js';
import { fakeBolt, type Behaviour } from './fake-bolt.js';
import { expectNothingMarked, writtenLines } from './marked-events.js';
import { MARKED_CONNECTION, SOURCE_LOGIN, SOURCE_PASSWORD, useMarkedInstallations } from './marked-installations.js';

/**
 * The errors the real driver raises, not a stand-in for the source: nothing listens, or a listener on the loopback address speaks the wrong protocol or refuses in words that hold every
 * secret of the connection. No database is asked. Not covered: a certificate that is refused, and the faults of a cluster that answers (a routing table, a change of leader).
 */
const install = useMarkedInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

/** A name no resolver has (`.invalid` is reserved), answered here with the loopback address, so the test asks nothing of the machine's resolver. */
const HOST = `${marked('driver-host')}.invalid`;
const SECRETS = { 'source login': SOURCE_LOGIN, 'source password': SOURCE_PASSWORD, 'source host': HOST, 'source database name': MARKED_CONNECTION.database };
const ECHO = `refused for ${SOURCE_LOGIN} with ${SOURCE_PASSWORD} at ${HOST}, database ${MARKED_CONNECTION.database}`;

const servers: Server[] = [];
const sockets = new Set<Socket>();
const systemLookup = dns.lookup;
/** How often the name above was looked up. */
let lookups = 0;
beforeAll(() => {
  // the driver looks a name up with `dns.lookup` and connects to what it is given
  dns.lookup = ((hostname: string, ...rest: unknown[]) => {
    if (hostname !== HOST) return (systemLookup as (...args: unknown[]) => void)(hostname, ...rest);
    lookups += 1;
    const done = rest.at(-1) as (...args: unknown[]) => void;
    const all = (rest[0] as { all?: boolean }).all === true;
    process.nextTick(() => (all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)));
  }) as typeof dns.lookup;
});
afterAll(async () => {
  dns.lookup = systemLookup;
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
});

/** A port of the loopback address with the named behaviour behind it, what was received there and how many failures were sent from it. */
async function source(behaviour: Behaviour): Promise<{ port: number; received: () => number; failures: () => number }> {
  let received = 0;
  let failures = 0;
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('data', (data) => (received += data.length));
    fakeBolt(socket, behaviour, ECHO, () => (failures += 1));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  if (behaviour === 'nothing listens') await new Promise((resolve) => server.close(resolve));
  else servers.push(server);
  return { port, received: () => received, failures: () => failures };
}

/** What the driver itself raises at that address, so that a case is known to meet the fault it names. */
async function raisedAt(uri: string): Promise<{ code: string; message: string }> {
  const driver = neo4jDriverFactory({ uri, username: SOURCE_LOGIN, password: SOURCE_PASSWORD, maxConnectionPoolSize: 1, connectionAcquisitionTimeout: 2000, connectionTimeout: 1000 });
  const session = driver.session({ database: MARKED_CONNECTION.database, defaultAccessMode: 'READ', fetchSize: 10 });
  try {
    const transaction = await session.beginTransaction({ timeout: 2000, metadata: {} });
    return await new Promise((resolve, reject) =>
      transaction.run('RETURN 1', {}).subscribe({ onNext: () => undefined, onCompleted: () => reject(new Error('the read succeeded')), onError: (error) => resolve(error as { code: string; message: string }) }),
    );
  } catch (error) {
    return error as { code: string; message: string };
  } finally {
    await session.close().catch(() => undefined);
    await driver.close();
  }
}

/** What reads the source: the test of the connection, the opening of an investigation and the read of one record. */
const REACHES: readonly Sent[] = [
  { method: 'POST', url: '/v1/sources/demo/test' },
  { method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' } } },
  { method: 'GET', url: '/v1/entities/demo/widget/W-1' },
];
/** What tells of the source from what the application holds. */
const SHOWS: readonly Sent[] = [
  { method: 'GET', url: '/v1/sources' },
  { method: 'GET', url: '/v1/sources/demo/profile' },
  { method: 'GET', url: '/v1/admin/sources' },
  { method: 'GET', url: '/v1/admin/overview' },
];

interface Case {
  readonly behaviour: Behaviour;
  readonly scheme?: 'neo4j';
  /** What the driver raises, as its code and message. */
  readonly raises: RegExp;
  /** The connection test's reason, or the code of its error answer. */
  readonly tested: string;
  /** The status and code of the answer to the opening of an investigation. */
  readonly opened: readonly [number, string];
  /** What the log says of the reads the requests made, where the application logs the fault. */
  readonly logged?: string;
}

const UNREACHABLE = 'The source could not be reached.';
const CASES: readonly Case[] = [
  { behaviour: 'nothing listens', raises: /ServiceUnavailable: Failed to connect/, tested: UNREACHABLE, opened: [503, 'SOURCE_UNAVAILABLE'] },
  { behaviour: 'nothing listens', scheme: 'neo4j', raises: /ServiceUnavailable/, tested: UNREACHABLE, opened: [503, 'SOURCE_UNAVAILABLE'] },
  { behaviour: 'answers in another protocol', raises: /Server responded HTTP/, tested: 'INTERNAL_ERROR', opened: [500, 'INTERNAL_ERROR'], logged: '"source.read_failed"' },
  { behaviour: 'never answers', raises: /Connection acquisition timed out/, tested: UNREACHABLE, opened: [503, 'SOURCE_UNAVAILABLE'] },
  { behaviour: 'breaks off after the sign-in', raises: /ServiceUnavailable|SessionExpired/, tested: UNREACHABLE, opened: [503, 'SOURCE_UNAVAILABLE'] },
  { behaviour: 'refuses the sign-in', raises: /Security\.Unauthorized/, tested: 'The source refused the sign-in.', opened: [503, 'SOURCE_UNAVAILABLE'], logged: 'Neo.ClientError.Security.Unauthorized' },
  { behaviour: 'has no such database', raises: /Database\.DatabaseNotFound/, tested: 'The database named in the mapping does not exist on the server.', opened: [503, 'SOURCE_UNAVAILABLE'], logged: 'Neo.ClientError.Database.DatabaseNotFound' },
  { behaviour: 'refuses the read', raises: /Security\.Forbidden/, tested: 'The source refused the read.', opened: [503, 'SOURCE_UNAVAILABLE'], logged: 'Neo.ClientError.Security.Forbidden' },
  { behaviour: 'times the transaction out', raises: /Transaction\.TransactionTimedOut/, tested: 'The source did not answer in time.', opened: [504, 'QUERY_TIMEOUT'] },
  { behaviour: 'fails the statement', raises: /Statement\.SyntaxError/, tested: 'INTERNAL_ERROR', opened: [500, 'INTERNAL_ERROR'], logged: 'Neo.ClientError.Statement.SyntaxError' },
  { behaviour: 'fails part way through a result', raises: /Statement\.ArithmeticError/, tested: 'INTERNAL_ERROR', opened: [500, 'INTERNAL_ERROR'], logged: 'Neo.ClientError.Statement.ArithmeticError' },
];
/** The behaviours in which the server's own words hold the secrets, so that there is something to leak. */
const ECHOES = (behaviour: Behaviour): boolean => /^(refuses|has no|times|fails)/.test(behaviour);

describe('the errors of the real driver reach no answer, log or event with a secret of the connection', () => {
  it.each(CASES.map((each) => [each.behaviour, each.scheme ?? 'bolt', each] as const))('when the source %s, over %s', async (behaviour, scheme, expected) => {
    const listener = await source(behaviour);
    const uri = `${scheme}://${HOST}:${listener.port}`;
    const looked = lookups;
    const raised = await raisedAt(uri);
    expect(lookups, 'the driver looks the name up here').toBeGreaterThan(looked);
    expect(`${raised.code}: ${raised.message}`).toMatch(expected.raises);
    if (ECHOES(behaviour)) for (const secret of Object.values(SECRETS)) expect(raised.message).toContain(secret);
    // the driver's own words for a routing it could not find name the database
    if (scheme === 'neo4j') expect(raised.message).toContain(MARKED_CONNECTION.database);

    const lookedByThen = lookups;
    const site = await install('user_based', { io: { openSourceGate: createSourceGate }, declares: { uri, budgets: { timeout_ms: 2000, queue_wait_ms: 1000 } } });
    const admin = await site.signIn(site.people.first);
    await setRole(site, admin.userId, 'administrator');
    // what the start read and logged is before this, and does not count for the requests
    const startLog = site.logged().length;
    const surfaces: Surface[] = [];
    const answers: { statusCode: number; body: string }[] = [];
    for (const sent of [...REACHES, ...SHOWS]) {
      const received = listener.received();
      const failures = listener.failures();
      const answer = await site.call(admin, sent);
      const name = `${sent.method} ${sent.url}`;
      surfaces.push(...surfacesOf(name, name, answer));
      answers.push(answer);
      if (SHOWS.includes(sent)) expect(answer.statusCode, `${name}: ${answer.body}`).toBe(200);
      else if (behaviour !== 'nothing listens') expect(listener.received(), `${name} reaches the listener`).toBeGreaterThan(received);
      if (REACHES.includes(sent) && ECHOES(behaviour)) expect(listener.failures(), `${name} is sent a failure`).toBeGreaterThan(failures);
    }
    expect(lookups, 'the application looks the name up here, at its start or for a request').toBeGreaterThan(lookedByThen);
    const [tested, opened, read] = answers;
    expect(read?.statusCode, `the read of one record is not answered: ${read?.body}`).toBeGreaterThanOrEqual(500);
    const test = JSON.parse(tested?.body ?? '{}') as { stateReason?: string; error?: { code: string } };
    expect(test.stateReason ?? test.error?.code).toBe(expected.tested);
    expect([opened?.statusCode, (JSON.parse(opened?.body ?? '{}') as { error?: { code: string } }).error?.code]).toEqual(expected.opened);
    if (expected.logged !== undefined) expect(site.logged().slice(startLog)).toContain(expected.logged);

    const trail = await site.sql('SELECT to_jsonb(t)::text AS row FROM audit_events t');
    const written: Surface[] = [
      { where: 'the application log', text: site.logged() },
      ...writtenLines().map((text) => ({ where: `an output line (${text.slice(0, 160)})`, text })),
      ...trail.map(({ row }) => ({ where: 'an audit row', text: String(row) })),
    ];
    expect(trail.length, 'the trail is read').toBeGreaterThan(0);
    expect(secretsIn([...surfaces, ...written], SECRETS)).toEqual([]);
    await expectNothingMarked(site.database);
  });
});
