import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createAuditStore } from '../audit/store-sink.js';
import { assembleGate } from '../gate/assemble.js';
import type { SourceGateOptions } from '../gate/source-gate.js';
import { createNeo4jExecutor } from '../sources/executor.js';
import { createMemoryAuditStore } from '../testing/memory-audit-store.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Seams } from '../seams/seams.js';
import { uuidv7 } from '../identity/uuid.js';
import { memoryAppStore, memoryStoreWith, type MemoryAppStore } from '../testing/app-store.js';
import { fakeProbeDriver, type FakeProbeBehaviour } from '../testing/fake-probe-driver.js';
import { fakeDrivers, neo4jError, type FakeBehaviour } from '../testing/fake-source-driver.js';
import { sourceWith } from '../testing/gate-fixtures.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { SERVER_ROW } from '../testing/source-tester.js';
import { runTestSourceCommand, type CommandStore, type TestSourceIo } from './command.js';

const folder = mkdtempSync(join(tmpdir(), 'test-source-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const DEGREE_PASS = 'Degree counts: pass\n  person: cheap (KNOWS, HAS LINE)\n  order_line: cheap (HAS LINE)\n  found on Neo4j 5.26.32\n';

const DATABASE_URL = 'postgres://app_user:MARKER_DB_PASSWORD@db.example.test:5432/neburyx';
const AUTH = { kind: 'basic', username_env: 'MARKER_USER_VAR', password_env: 'MARKER_PASS_VAR' };
const SOURCE_ENV = { MARKER_USER_VAR: 'MARKER_USER_VALUE', MARKER_PASS_VAR: 'MARKER_PASS_VALUE' };
const URI = 'neo4j+s://MARKER_HOST.example.test:7687';

let counter = 0;
function mappingFile(...ids: string[]): string {
  counter += 1;
  const file = join(folder, `neburyx-${counter}.yaml`);
  writeFileSync(file, fileOf(...ids.map((id) => sourceWith(id, { uri: URI, auth: AUTH }))));
  return file;
}

const env = (extra: Record<string, string | undefined> = {}) => ({ DATABASE_URL, NEBURYX_CONFIG: mappingFile('alpha', 'beta'), ...SOURCE_ENV, ...extra });
interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  readonly store: MemoryAppStore;
  readonly fake: ReturnType<typeof fakeDrivers>;
  readonly audit: ReturnType<typeof createMemoryAuditStore>;
}

async function run(args: readonly string[], environment: Record<string, string | undefined>, behaviour: FakeBehaviour = { rows: [SERVER_ROW] }, overrides: Partial<TestSourceIo> = {}, seams: Partial<Seams> = {}, store: MemoryAppStore = memoryAppStore()): Promise<Run> {
  let out = '';
  let err = '';
  const audit = createMemoryAuditStore();
  const fake = fakeDrivers(behaviour);
  const code = await runTestSourceCommand(args, environment, {
    stdout: { write: (text) => (out += text) },
    stderr: { write: (text) => (err += text) },
    clock: () => Date.UTC(2026, 10, 2, 10, 0, 0),
    openStore: () => store,
    openAuditStore: () => audit,
    openSourceGate: (options: SourceGateOptions) => {
      // the gate of the command is given the durable sink of the store the command opened
      const defaults = communitySeams();
      const executor = createNeo4jExecutor({ sources: options.mapping.sources, env: options.env, logger: options.logger, createDriver: fake.factory });
      const parts = assembleGate({ mapping: options.mapping, seams: { policy: defaults.policy, coordinator: defaults.coordinator, audit: defaults.audit, readAudit: options.seams.readAudit ?? defaults.audit, ...seams }, executor, logger: options.logger });
      return { ...parts, close: () => executor.close() };
    },
    ...overrides,
  });
  return { code, out, err, store, fake, audit };
}

describe('the audit of the reads of the command', () => {
  it('stores an event for each read of the source in the audit store of the database it was given', async () => {
    const result = await run(['--name', 'alpha'], env(), { rows: [SERVER_ROW] });
    expect(result.audit.events.length).toBeGreaterThan(0);
    expect(result.audit.events.map((event) => event.action)).toContain('source.capabilities');
  });

  it('stops with exit 1 and a clear line, and reads nothing from the source, when the store cannot take a write', async () => {
    const down = createMemoryAuditStore();
    down.failProbe = true;
    const result = await run(['--name', 'alpha'], env(), { rows: [SERVER_ROW] }, { openAuditStore: () => down });
    expect(result.code).toBe(1);
    expect(result.err).toContain('the audit store cannot take a write');
    expect(result.fake.drivers).toEqual([]);
    expect(result.out).toBe('');
  });
});

describe('a usage error', () => {
  it.each([[[]], [['--name']], [['--write-probe']], [['--name', 'alpha', 'extra']]])('prints the usage on stderr and exits 2 for %j', async (args) => {
    const result = await run(args, env());
    expect(result.code).toBe(2);
    expect(result.err).toBe('usage: neburyx test-source --name <source> [--write-probe]\n');
    expect(result.out).toBe('');
    expect(result.fake.drivers).toEqual([]);
  });
});

describe('a source that answers', () => {
  it('prints plain lines with the server, the verdict, the operations, the mapping counts and the time, and exits 0', async () => {
    const result = await run(['--name', 'alpha'], env());
    expect(result.code).toBe(0);
    expect(result.err).toBe('');
    expect(result.out).toContain('Source: alpha\nOutcome: pass\nState: connected\nServer: Neo4j Kernel 5.26.32 (community)\nVersion supported: yes\n');
    expect(result.out).toContain('Operations: execute (supported), searchEntities (by-template)');
    expect(result.out).toContain('Mapping: 2 entity types, 2 relationship types, 0 derived rules\nRead-only: not verified\nLogin can write: unknown\nMapping checks: pass\nChecked at: 2026-11-02T10:00:00.000Z\n');
    expect(result.store.checks).toHaveLength(1);
    expect(result.fake.drivers[0]?.closeCalls).toBe(1);
    expect(result.store.checks[0]).toMatchObject({ triggeredBy: (await result.store.localPrincipal()).id });
  });

  it('prints that the privileges were inspected and the login cannot write, for a listing with no right beyond reading', async () => {
    const result = await run(['--name', 'alpha'], env(), { rows: [SERVER_ROW], privileges: [] });
    expect(result.code).toBe(0);
    expect(result.out).toContain('Outcome: pass\nState: connected\n');
    expect(result.out).toContain('Read-only: privileges inspected\nLogin can write: no\nMapping checks: pass\nChecked at:');
  });

  it('exits 0 and prints the fixed reason and that the login can write, for a listing that grants a write right', async () => {
    const result = await run(['--name', 'alpha'], env(), { rows: [SERVER_ROW], privileges: [{ access: 'GRANTED', action: 'write', resource: 'graph', graph: '*', segment: 'NODE(*)' }] });
    expect(result.code).toBe(0);
    expect(result.out).toContain('Outcome: warn\nState: degraded\nReason: The login can write to the source; give Neburyx a login that can only read.\n');
    expect(result.out).toContain('Read-only: privileges inspected\nLogin can write: yes\n');
  });

  it('exits 0 and prints the reason for a version outside the support matrix', async () => {
    const result = await run(['--name', 'alpha'], env(), { rows: [{ ...SERVER_ROW, version: '4.4.0' }] });
    expect(result.code).toBe(0);
    expect(result.out).toContain('Outcome: warn\nState: degraded\nReason: The server version is not on the support matrix.\n');
  });

  it('sees seven read transactions in read mode, one for each of the capabilities, the privileges, the labels and types, the indexes and the three degree probes, and nothing else', async () => {
    const result = await run(['--name', 'alpha'], env());
    expect(result.fake.drivers).toHaveLength(1);
    const sessions = result.fake.drivers[0]?.sessions ?? [];
    expect(sessions).toHaveLength(7);
    for (const session of sessions) {
      expect(session.config.defaultAccessMode).toBe('READ');
      expect(session.begins).toHaveLength(1);
    }
    expect(sessions.flatMap((session) => session.queries.map((query) => query.cypher))).toEqual([
      "CALL dbms.components() YIELD name, versions, edition WHERE name = 'Neo4j Kernel' RETURN name, versions[0] AS version, edition",
      "SHOW USER PRIVILEGES YIELD access, action, resource, graph, segment WHERE NOT action IN ['access', 'traverse', 'read', 'match', 'execute', 'execute_function', 'load', 'show_index', 'show_constraint'] RETURN DISTINCT access, action, resource, graph, segment LIMIT $limit + 1",
      'CALL { CALL db.labels() YIELD label RETURN collect(label) AS labels } CALL { CALL db.relationshipTypes() YIELD relationshipType RETURN collect(relationshipType) AS types } RETURN [l IN $mappedLabels WHERE l IN labels] AS labels, [t IN $mappedTypes WHERE t IN types] AS types',
      "SHOW INDEXES YIELD type, entityType, labelsOrTypes, properties, state, owningConstraint WHERE type IN ['RANGE', 'TEXT'] AND labelsOrTypes[0] IN ($mappedLabels + $mappedTypes) AND properties[0] IN $mappedProperties RETURN collect({type: type, entityType: entityType, name: labelsOrTypes[0], property: properties[0], single: size(properties) = 1, state: state, constrained: owningConstraint IS NOT NULL})[..500] AS indexes, count(*) > 500 AS truncated",
      'PROFILE MATCH (n:`Person`) WITH n LIMIT 1 RETURN COUNT { (n)-[:`KNOWS`]->() } AS outgoing, COUNT { (n)<-[:`KNOWS`]-() } AS incoming',
      'PROFILE MATCH (n:`Person`) WITH n LIMIT 1 RETURN COUNT { (n)-[:`HAS LINE`]->() } AS outgoing, COUNT { (n)<-[:`HAS LINE`]-() } AS incoming',
      'PROFILE MATCH (n:`Order Line`) WITH n LIMIT 1 RETURN COUNT { (n)-[:`HAS LINE`]->() } AS outgoing, COUNT { (n)<-[:`HAS LINE`]-() } AS incoming',
    ]);
    expect(result.fake.forbidden).toEqual([]);
  });
});

describe('the mapping checks in the output', () => {
  it('prints that they pass, and a line for each finding with its severity and message when they do not', async () => {
    const fits = await run(['--name', 'alpha'], env());
    expect(fits.out).toContain('Mapping checks: pass\nChecked at:');
    const wrong = await run(['--name', 'alpha'], env(), { rows: [SERVER_ROW], schemaTokens: [{ labels: [], types: [] }] });
    expect(wrong.code).toBe(1);
    expect(wrong.out).toContain('Outcome: fail\nState: unavailable\nReason: The mapping does not fit the source: ');
    expect(wrong.out).toContain('Mapping checks: fail\n  fail: Entity type "person" (label "Person"): no node carries the label\n  fail: Entity type "order_line" (label "Order Line"): no node carries the label\n');
    expect(wrong.out).toContain('  fail: Relationship type "KNOWS" from "person" to "person": no relationship of the type exists\n');
    expect(wrong.store.checks).toHaveLength(1);
  });

  it('prints not verified for a login that may not list indexes, and not run for a source that did not answer', async () => {
    const refused = await run(['--name', 'alpha'], env(), { rows: [SERVER_ROW], schemaError: { read: 'indexes', error: neo4jError('Neo.ClientError.Security.Forbidden') } });
    expect(refused.code).toBe(0);
    expect(refused.out).toContain('Mapping checks: not verified\n  warn: The index checks were not verified because the login may not list indexes (grant SHOW INDEX and SHOW CONSTRAINT); a search on this source may scan.\n');
    const down = await run(['--name', 'alpha'], env(), { beginError: neo4jError('ServiceUnavailable') });
    expect(down.out).toContain('Mapping checks: not run\n');
  });

  it('says the source could not be tested, and stores nothing, when a schema read times out', async () => {
    const result = await run(['--name', 'alpha'], env(), { rows: [SERVER_ROW], schemaError: { read: 'tokens', error: neo4jError('Neo.ClientError.Transaction.TransactionTimedOut') } });
    expect([result.code, result.err, result.out]).toEqual([1, 'the source did not answer in time; try again\n', '']);
    expect(result.store.checks).toEqual([]);
  });
});

describe('the degree results', () => {
  it('prints a line for each entity type, the version they were found on and no warning, when every count is answered from the degree', async () => {
    const result = await run(['--name', 'alpha'], env());
    expect(result.code).toBe(0);
    expect(result.out).toContain(`Checked at: 2026-11-02T10:00:00.000Z\n${DEGREE_PASS}`);
    expect(result.out.endsWith(DEGREE_PASS)).toBe(true);
  });

  it('prints each type with its words and each warning on a line of its own, and the outcome and the exit code are those of the other checks', async () => {
    const expand = { rows: [SERVER_ROW], degree: { plan: [{ name: 'Expand(All)', details: '(n)-[:T]->()', dbHits: 99 }] } };
    const result = await run(['--name', 'alpha'], env(), expand);
    expect(result.code).toBe(0);
    expect(result.out).toContain('Outcome: pass\nState: connected\n');
    expect(result.out).toContain(
      'Degree counts: warn\n  person: not cheap (KNOWS, HAS LINE)\n  order_line: not cheap (HAS LINE)\n  found on Neo4j 5.26.32\n' +
        '  warn: Degree counts are estimated for person: no cheap per-type degree index\n  warn: Degree counts are estimated for order_line: no cheap per-type degree index\n',
    );
    expect(result.out).not.toMatch(/Expand|dbHits|99/);
  });

  it('prints that the type could not be told when the plan is not recognised', async () => {
    const result = await run(['--name', 'alpha'], env(), { rows: [SERVER_ROW], degree: { plan: [{ name: 'Projection', details: 'other', dbHits: 1 }] } });
    expect(result.out).toContain('  person: could not tell (KNOWS, HAS LINE)\n');
    expect(result.out).toContain("  warn: Degree counts could not be checked for person: the server's plan was not one this check recognizes\n");
  });

  it('prints that the counts were not checked, and nothing about types, when the probes did not run', async () => {
    const result = await run(['--name', 'alpha'], env(), { rows: [{ ...SERVER_ROW, version: '4.4.0' }] });
    expect(result.out.endsWith('Checked at: 2026-11-02T10:00:00.000Z\nDegree counts: not checked\n')).toBe(true);
    const down = await run(['--name', 'alpha'], env(), { beginError: neo4jError('ServiceUnavailable') });
    expect(down.out.endsWith('Degree counts: not checked\n')).toBe(true);
  });
});

describe('the write probe flag', () => {
  const READ_ONLY = { rows: [SERVER_ROW], privileges: [] };
  const probeRun = (args: readonly string[], probe: FakeProbeBehaviour = {}, behaviour: FakeBehaviour = READ_ONLY) => {
    const probes = fakeProbeDriver(probe);
    return run(args, env(), behaviour, { openProbeDriver: probes.factory }).then((result) => ({ ...result, probes }));
  };

  it.each([[['--name', 'alpha', '--write-probe']], [['--write-probe', '--name', 'alpha']]])('runs the probe with %j and says so on stderr before it opens the transaction', async (args) => {
    const result = await probeRun(args);
    expect(result.err).toBe('write probe: opening a write transaction on source alpha and rolling it back\n');
    expect(result.probes.sessions).toHaveLength(1);
    expect(result.probes.sessions[0]?.statements).toEqual(['CREATE () RETURN 1 AS probe']);
    expect(result.probes.sessions[0]?.rollbacks).toBe(1);
    expect(result.probes.forbidden).toEqual([]);
  });

  it('runs no probe and opens no probe driver without the flag', async () => {
    const probes = fakeProbeDriver();
    const result = await run(['--name', 'alpha'], env(), READ_ONLY, { openProbeDriver: probes.factory });
    expect(result.err).toBe('');
    expect(result.out).not.toContain('Write probe');
    expect(probes.settings).toEqual([]);
  });

  it('prints that the login can write, with outcome warn and the write probe as the check, when the statement is accepted', async () => {
    const result = await probeRun(['--name', 'alpha', '--write-probe']);
    expect(result.code).toBe(0);
    expect(result.out).toContain('Outcome: warn\nState: degraded\nReason: The login can write to the source; give Neburyx a login that can only read.\n');
    expect(result.out).toContain('Read-only: write probe\nLogin can write: yes\nMapping checks: pass\nChecked at: 2026-11-02T10:00:00.000Z\n' + DEGREE_PASS + 'Write probe: login can write\n');
    expect(result.store.checks[0]?.report).toMatchObject({ readOnlyCheck: 'write-probe', loginCanWrite: true, outcome: 'warn' });
  });

  it('prints that the server refused to create a node, and that the login cannot write, when the privileges showed no write right', async () => {
    const result = await probeRun(['--name', 'alpha', '--write-probe'], { runError: neo4jError('Neo.ClientError.Security.Forbidden') });
    expect(result.out).toContain('Outcome: pass\nState: connected\n');
    expect(result.out).toContain('Read-only: write probe\nLogin can write: no\nMapping checks: pass\nChecked at: 2026-11-02T10:00:00.000Z\n' + DEGREE_PASS + 'Write probe: the server refused to create a node\n');
    expect(result.store.checks[0]?.report).toMatchObject({ readOnlyCheck: 'write-probe', loginCanWrite: false });
  });

  it('keeps a write right that the privileges show when the server refuses to create a node, since that refusal does not show that the login cannot write', async () => {
    const result = await probeRun(['--name', 'alpha', '--write-probe'], { runError: neo4jError('Neo.ClientError.Security.Forbidden') }, { rows: [SERVER_ROW], privileges: [{ access: 'GRANTED', action: 'set_property', resource: 'property(note)', graph: '*', segment: 'NODE(*)' }] });
    expect(result.out).toContain('Outcome: warn\nState: degraded\nReason: The login can write to the source; give Neburyx a login that can only read.\n');
    expect(result.out).toContain('Read-only: privileges inspected\nLogin can write: yes\nMapping checks: pass\nChecked at: 2026-11-02T10:00:00.000Z\n' + DEGREE_PASS + 'Write probe: the server refused to create a node\n');
    expect(result.store.checks[0]?.report).toMatchObject({ readOnlyCheck: 'privileges-inspected', loginCanWrite: true, outcome: 'warn' });
  });

  it.each([
    ['a Community server that refuses the privileges', { rows: [SERVER_ROW] }, 'Read-only: not verified\nLogin can write: unknown\nMapping checks: pass', null, 'not-verified'],
    ['a listing of a login that only reads', READ_ONLY, 'Read-only: privileges inspected\nLogin can write: no\nMapping checks: pass', false, 'privileges-inspected'],
  ] as const)('keeps the result of the privileges for %s when the probe is inconclusive, and prints that it could not be completed', async (_name, behaviour, lines, canWrite, check) => {
    const result = await probeRun(['--name', 'alpha', '--write-probe'], { runError: neo4jError('Neo.TransientError.General.DatabaseUnavailable') }, behaviour);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`${lines}\nChecked at: 2026-11-02T10:00:00.000Z\n${DEGREE_PASS}Write probe: could not be completed\n`);
    expect(result.store.checks[0]?.report).toMatchObject({ readOnlyCheck: check, loginCanWrite: canWrite });
  });

  it('does not run the probe, and says so, for a source that did not answer', async () => {
    const probes = fakeProbeDriver();
    const result = await run(['--name', 'alpha', '--write-probe'], env(), { beginError: neo4jError('ServiceUnavailable') }, { openProbeDriver: probes.factory });
    expect(result.code).toBe(1);
    expect(result.out).toContain('Outcome: fail');
    expect(result.out.endsWith('Write probe: not run, the source did not answer\n')).toBe(true);
    expect(result.err).toBe('');
    expect(probes.settings).toEqual([]);
  });

  it('does not run the probe, and says so, for a server version outside the support matrix', async () => {
    const probes = fakeProbeDriver();
    const result = await run(['--name', 'alpha', '--write-probe'], env(), { rows: [{ ...SERVER_ROW, version: '4.4.0' }], privileges: [] }, { openProbeDriver: probes.factory });
    expect(result.code).toBe(0);
    expect(result.out.endsWith('Write probe: not run, the server version is not on the support matrix\n')).toBe(true);
    expect(result.err).toBe('');
    expect(probes.settings).toEqual([]);
  });

  it('writes the line of a rollback that failed to stderr, as the fields only, after the notice', async () => {
    const result = await probeRun(['--name', 'alpha', '--write-probe'], { rollbackError: neo4jError('ServiceUnavailable', 'MARKER_MESSAGE') });
    expect(result.code).toBe(0);
    expect(result.err).toBe('write probe: opening a write transaction on source alpha and rolling it back\n{"event":"source.write_probe_rollback_failed","sourceId":"alpha"}\n');
    expect(result.out).toContain('Write probe: login can write\n');
  });

  it('prints nothing of the credentials, the address or the driver message', async () => {
    const result = await probeRun(['--name', 'alpha', '--write-probe'], { runError: neo4jError('Neo.ClientError.Security.Forbidden', 'MARKER_MESSAGE bolt://MARKER_HOST') });
    expect(result.out + result.err).not.toContain('MARKER');
  });
});

describe('a source that does not answer', () => {
  it('prints the fixed reason and exits 1', async () => {
    const result = await run(['--name', 'alpha'], env(), { beginError: neo4jError('ServiceUnavailable', 'MARKER_MESSAGE') });
    expect(result.code).toBe(1);
    expect(result.out).toContain('Outcome: fail\nState: unavailable\nReason: The source could not be reached.\nServer: not reached\nVersion supported: unknown\nOperations: none\n');
    expect(result.out + result.err).not.toContain('MARKER');
  });
});

describe('a run that is not a verdict about the source', () => {
  it.each([
    ['a busy source', { coordinator: { acquireRead: () => Promise.resolve({ status: 'busy' as const }) } }, 'the source is busy; try again shortly\n'],
    ['a policy that denies', { policy: { authorizeSource: () => Promise.resolve({ allowed: false as const, reason: 'denied' }) } }, 'you are not allowed to test this source\n'],
    ['a coordinator that refuses', { coordinator: { acquireRead: () => Promise.resolve({ status: 'unavailable' as const }) } }, 'the source could not be tested; try again\n'],
  ])('prints one plain line for %s and exits 1', async (_name, seams, line) => {
    const result = await run(['--name', 'alpha'], env(), { rows: [SERVER_ROW] }, {}, seams);
    expect(result.code).toBe(1);
    expect(result.err).toBe(line);
    expect(result.out).toBe('');
    expect(result.store.checks).toEqual([]);
  });

  it('prints one plain line for a full pool and for an unexpected error', async () => {
    const full = await run(['--name', 'alpha'], env(), { beginError: neo4jError('N/A', 'Connection acquisition timed out in 2000 ms.') });
    expect([full.code, full.err]).toEqual([1, 'the source could not be tested; try again\n']);
    const odd = await run(['--name', 'alpha'], env(), { beginError: neo4jError('Neo.ClientError.Statement.SyntaxError', 'MARKER_MESSAGE') });
    expect([odd.code, odd.err]).toEqual([1, 'the source could not be tested; try again\n']);
  });
});

describe('a configuration or database problem', () => {
  it('exits 2 for a name that is not configured and lists the configured ids', async () => {
    const result = await run(['--name', 'gamma'], env());
    expect(result.code).toBe(2);
    expect(result.err).toBe('no source named gamma is configured; configured sources: alpha, beta\n');
  });

  it('exits 1 with its own message when NEBURYX_CONFIG is not set', async () => {
    const result = await run(['--name', 'alpha'], env({ NEBURYX_CONFIG: undefined }));
    expect([result.code, result.err]).toEqual([1, 'test-source needs NEBURYX_CONFIG, the path of the mapping file\n']);
  });

  it('exits 1 with the configuration message for DATABASE_URL, and for a bad one', async () => {
    expect((await run(['--name', 'alpha'], env({ DATABASE_URL: undefined }))).err).toBe('invalid configuration: DATABASE_URL\n');
    expect((await run(['--name', 'alpha'], env({ DATABASE_URL: 'mysql://x' }))).err).toBe('invalid configuration: DATABASE_URL\n');
  });

  it('exits 1 with the message of the loader for an invalid mapping, naming no value', async () => {
    const file = join(folder, 'broken.yaml');
    writeFileSync(file, 'sources: [');
    const result = await run(['--name', 'alpha'], env({ NEBURYX_CONFIG: file }));
    expect(result.code).toBe(1);
    expect(result.err.length).toBeGreaterThan(0);
    expect(result.fake.drivers).toEqual([]);
  });

  it('exits 1 with the message of the loader for a rule that names a type the source does not declare', async () => {
    const file = join(folder, 'ruled.yaml');
    writeFileSync(file, fileOf(baseSource({ id: 'alpha', hidden_types: { viewer: { entities: ['node_z'] } } })));
    const result = await run(['--name', 'alpha'], env({ NEBURYX_CONFIG: file }));
    expect(result.code).toBe(1);
    expect(result.err).toContain("names a type this source's mapping does not declare");
    expect(result.fake.drivers).toEqual([]);
  });

  it('exits 1 with the message of the loader for an inconsistent role, and opens neither the store nor the gate', async () => {
    const file = join(folder, 'role.yaml');
    writeFileSync(file, fileOf(baseSource({ id: 'alpha', relationships: [{ type: 'LINKS', from: 'node_a', to: 'node_b', analysis: { value_property: 'quantity' } }] })));
    const openStore = vi.fn(() => memoryAppStore());
    const openSourceGate = vi.fn();
    const result = await run(['--name', 'alpha'], env({ NEBURYX_CONFIG: file }), { rows: [SERVER_ROW] }, { openStore, openSourceGate });
    expect(result.code).toBe(1);
    expect(result.err).toContain('analysis.value_property');
    expect(openStore).not.toHaveBeenCalled();
    expect(openSourceGate).not.toHaveBeenCalled();
  });

  it.each([
    ['an intermediary leg the source does not map', { first_leg: 'MISSING', second_leg: 'OUT' }, 'intermediary.first_leg', 'not a relationship type'],
    ['two legs of one type', { first_leg: 'IN', second_leg: 'IN' }, 'intermediary.second_leg', 'must differ'],
    ['an intermediary property the type does not read', { first_leg: 'IN', second_leg: 'OUT', value_property: 'other' }, 'intermediary.value_property', 'does not read'],
  ])('exits 1 with the loader message for %s, and opens neither the store nor the gate', async (_name, intermediary, place, reason) => {
    const file = join(folder, 'intermediary.yaml');
    writeFileSync(file, fileOf(baseSource({
      id: 'alpha',
      entities: [{ type: 'node_a', label: 'A', stable_id: 'id' }, { type: 'node_m', label: 'M', stable_id: 'key', intermediary }],
      relationships: [{ type: 'IN', from: 'node_a', to: 'node_m', stable_id: 'legId' }, { type: 'OUT', from: 'node_m', to: 'node_a', stable_id: 'legId' }],
    })));
    const openStore = vi.fn(() => memoryAppStore());
    const openSourceGate = vi.fn();
    const result = await run(['--name', 'alpha'], env({ NEBURYX_CONFIG: file }), { rows: [SERVER_ROW] }, { openStore, openSourceGate });
    expect(result.code).toBe(1);
    expect(result.err).toContain(place);
    expect(result.err).toContain(reason);
    expect(result.err).toContain('node_m');
    expect(openStore).not.toHaveBeenCalled();
    expect(openSourceGate).not.toHaveBeenCalled();
  });

  it.each([
    ['ECONNREFUSED', undefined, 'the database could not be reached\n'],
    ['ECONNRESET', undefined, 'the database could not be reached\n'],
    ['57P01', undefined, 'the database could not be reached\n'],
    ['28P01', undefined, 'the database could not be reached\n'],
    [undefined, 'timeout exceeded when trying to connect', 'the database could not be reached\n'],
    ['42P01', undefined, 'the database schema is behind this version; run neburyx migrate\n'],
    ['42703', undefined, 'the database schema is behind this version; run neburyx migrate\n'],
  ])('exits 1 with a plain line when the database fails with code %s and message %s, with no connection detail', async (code, text, line) => {
    const failure = Object.assign(new Error(text ?? 'MARKER_DB_PASSWORD at db.example.test'), code === undefined ? {} : { code });
    const store: CommandStore = { ...memoryAppStore(), localPrincipal: () => Promise.reject(failure) };
    const result = await run(['--name', 'alpha'], env(), { rows: [SERVER_ROW] }, { openStore: () => store });
    expect([result.code, result.err]).toEqual([1, line]);
    expect(result.err).not.toContain('MARKER');
  });

  it('exits 1 and says the API must be started once when the local identity is missing', async () => {
    const store: CommandStore = { ...memoryAppStore(), localPrincipal: () => Promise.reject(new Error('the deployment row or the local user is missing')) };
    const result = await run(['--name', 'alpha'], env(), { rows: [SERVER_ROW] }, { openStore: () => store });
    expect([result.code, result.err]).toEqual([1, 'the local identity is missing; start the API once so that it creates it\n']);
  });

  it('exits 1 and says the API must be started once when the source has no row or is removed', async () => {
    const store = memoryStoreWith({ inactiveSources: ['alpha'] });
    const result = await run(['--name', 'alpha'], env(), { rows: [SERVER_ROW] }, {}, {}, store);
    expect([result.code, result.err]).toEqual([1, 'the database does not know this source yet; start the API once so that it creates the local identity and the sources\n']);
    expect(result.fake.drivers).toEqual([]);
  });

  it('closes the gate and the store on every path', async () => {
    const closed: string[] = [];
    const store: CommandStore = { ...memoryAppStore(), close: () => (closed.push('store'), Promise.resolve()) };
    const result = await run(['--name', 'alpha'], env(), { beginError: neo4jError('Neo.ClientError.Statement.SyntaxError', 'x') }, { openStore: () => store });
    expect(closed).toEqual(['store']);
    expect(result.fake.drivers[0]?.closeCalls).toBe(1);
  });
});

describe('the event of the write probe', () => {
  const READ_ONLY = { rows: [SERVER_ROW], privileges: [] };
  const PROBE_ARGS = ['--name', 'alpha', '--write-probe'];
  const NOT_RECORDED = 'the write probe did not run: its event could not be stored, and no write is tried without it\n';
  const probeEvents = (audit: ReturnType<typeof createMemoryAuditStore>) => audit.events.filter((event) => event.action === 'source.write_probe');

  /** A store that takes the events of the reads and answers the probe's own as `answer` says. */
  function refusingTheProbe(answer: () => Promise<void>) {
    const audit = createMemoryAuditStore();
    const stored = audit.sink.record.bind(audit.sink);
    audit.sink.record = (event, options) => (event.action === 'source.write_probe' ? answer() : stored(event, options));
    return audit;
  }

  it('is stored before the write transaction is opened, with the person and the source and no detail', async () => {
    const probes = fakeProbeDriver();
    const audit = createMemoryAuditStore();
    const storedAtOpen: number[] = [];
    const result = await run(PROBE_ARGS, env(), READ_ONLY, {
      openAuditStore: () => audit,
      openProbeDriver: (settings) => {
        storedAtOpen.push(probeEvents(audit).length);
        return probes.factory(settings);
      },
    });
    expect(result.code).toBe(0);
    expect(storedAtOpen).toEqual([1]);
    const principal = await result.store.localPrincipal();
    expect(probeEvents(audit)).toEqual([{ actorId: principal.id, actorRole: principal.role, action: 'source.write_probe', result: 'success', sourceId: 'alpha', traceId: expect.stringMatching(/^tr-cli-\d+$/) }]);
  });

  /** The store's own writer over a pool that never answers: its write ends at its deadline. */
  const stalled = createAuditStore(
    { databaseUrl: DATABASE_URL, poolSize: 1, connectionTimeoutMs: 20, statementTimeoutMs: 20, queryTimeoutMs: 20, newId: uuidv7, onConnectionError: () => undefined },
    { createPool: () => ({ query: () => new Promise<never>(() => undefined), connect: () => new Promise<never>(() => undefined), end: () => Promise.resolve(), on: () => undefined }) },
  );

  it.each([
    ['rejects', () => Promise.reject(new Error('MARKER_STORE_DOWN'))],
    ['does not answer before the writer’s deadline', () => stalled.sink.record({ actorId: 'system', actorRole: 'system', action: 'source.write_probe', result: 'success', traceId: 'tr-test' })],
  ])('opens no write transaction, says so and exits 1 when the store %s', async (_name, answer) => {
    const probes = fakeProbeDriver();
    const result = await run(PROBE_ARGS, env(), READ_ONLY, { openProbeDriver: probes.factory, openAuditStore: () => refusingTheProbe(answer) });
    expect(result.code).toBe(1);
    expect(result.err).toBe(NOT_RECORDED);
    expect(result.out).toBe('');
    expect(probes.settings).toEqual([]);
    expect(probes.sessions).toEqual([]);
    expect(result.store.checks).toEqual([]);
  });

  it.each([
    ['without the flag', ['--name', 'alpha'], READ_ONLY],
    ['for a server version outside the support matrix', PROBE_ARGS, { rows: [{ ...SERVER_ROW, version: '4.4.0' }], privileges: [] }],
    ['for a source that did not answer', PROBE_ARGS, { beginError: neo4jError('ServiceUnavailable') }],
  ] as const)('is not written %s', async (_name, args, behaviour) => {
    const probes = fakeProbeDriver();
    const result = await run(args, env(), behaviour, { openProbeDriver: probes.factory });
    expect(probeEvents(result.audit)).toEqual([]);
    expect(probes.settings).toEqual([]);
  });

  it.each([
    ['the statement is accepted', {}],
    ['the server refuses it', { runError: neo4jError('Neo.ClientError.Security.Forbidden') }],
    ['it cannot be completed', { runError: neo4jError('Neo.TransientError.General.DatabaseUnavailable') }],
    ['the rollback fails', { rollbackError: neo4jError('ServiceUnavailable') }],
  ] as const)('says the same whatever the probe finds: %s', async (_name, behaviour) => {
    const probes = fakeProbeDriver(behaviour);
    const result = await run(PROBE_ARGS, env(), READ_ONLY, { openProbeDriver: probes.factory });
    expect(probeEvents(result.audit).map(({ actorId: _actor, traceId: _trace, ...rest }) => rest)).toEqual([{ actorRole: (await result.store.localPrincipal()).role, action: 'source.write_probe', result: 'success', sourceId: 'alpha' }]);
  });
});
