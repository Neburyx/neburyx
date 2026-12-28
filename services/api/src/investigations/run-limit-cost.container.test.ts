import { writeFileSync } from 'node:fs';
import { entityViewKey, type AuditSink, type ExtensionRequest } from '@neburyx/contracts';
import { DEFAULT_RUN_LIMITS, createAgentRunResultRoute, createAgentRuns, createMemoryAgentRunStore, createRunRecordReader } from '@neburyx/ee-ask';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCoverageService } from '../graph/coverage-service.js';
import { NO_DEGREE_VERDICTS } from '../source-test/usability.js';
import { createElementsReader } from '../graph/elements-reader.js';
import { createReadRefsService, type ReadRefsService } from '../graph/read-refs-service.js';
import { createShownReader, DEFAULT_SHOWN_LIMITS } from '../exports/shown-reader.js';
import { assembleGate } from '../gate/assemble.js';
import { createRequestLimiter } from '../rate/request-limiter.js';
import { communitySeams } from '../seams/community-seams.js';
import { createNeo4jExecutor } from '../sources/executor.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { baseSource, load } from '../testing/mapping.js';
import { startNeo4jContainer, type Neo4jContainer } from '../testing/neo4j-container.js';
import type { InvestigationService } from './investigation-service.js';
import { createSourceAccess } from './source-access.js';
import { createStoredCheck } from './stored-check.js';

const IMAGE = process.env['NBX_PLAN_IMAGE'];
// Run by hand only: it needs a file named for its times as well as the image, so a run of the other container tests leaves it out.
const RECORD = process.env['NBX_COST_RECORD'];
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const PRINCIPAL = LOCAL_IDENTITY.principal;
const N = 2100;

const entityKey = (at: number): string => entityViewKey({ sourceId: 'demo', entityType: 'maker', stableId: `m${at}` });
const storedKey = (at: number): string => JSON.stringify(['edge', 'demo', 'stored', 'KNOWS', 'maker', 'maker', `k${at}`]);
const aggregateKey = (at: number): string => JSON.stringify(['edge', 'demo', 'aggregate', 'PAID', entityKey(at), entityKey(at + 2)]);
const derivedKey = (at: number): string => JSON.stringify(['edge', 'demo', 'derived', 'shared-desk', entityKey(at), entityKey(at + 2)]);
const range = <T>(count: number, make: (at: number) => T): T[] => Array.from({ length: count }, (_, at) => make(at));

const MIXES: readonly (readonly [string, readonly string[]])[] = [
  ['2000 entities', range(2000, entityKey)],
  ['1000 entities + 1000 stored relationships', [...range(1000, entityKey), ...range(1000, storedKey)]],
  ['1000 entities + 700 stored + 300 aggregated', [...range(1000, entityKey), ...range(700, storedKey), ...range(300, aggregateKey)]],
  ['1000 entities + 1000 aggregated', [...range(1000, entityKey), ...range(1000, aggregateKey)]],
  ['2000 aggregated', range(2000, aggregateKey)],
  ['1000 entities + 1000 derived', [...range(1000, entityKey), ...range(1000, derivedKey)]],
  ['2000 derived', range(2000, derivedKey)],
];

describe.skipIf(IMAGE === undefined || RECORD === undefined)('the cost of reading a run result again', () => {
  let server: Neo4jContainer;
  let executor: ReturnType<typeof createNeo4jExecutor>;
  let mapping: ReturnType<typeof load>;
  const lines: string[] = [];
  const logger = { warn: () => undefined };

  beforeAll(async () => {
    server = await startNeo4jContainer(IMAGE ?? '', 240_000);
    const session = server.driver.session();
    try {
      await session.run('CREATE INDEX x_maker FOR (n:XMaker) ON (n.makerId)');
      await session.run('CREATE INDEX x_link FOR ()-[r:KNOWS]-() ON (r.linkId)');
      await session.run('UNWIND range(0, $last) AS i CREATE (:XMaker {makerId: \'m\' + toString(i), makerName: \'Ana \' + toString(i)})', { last: N + 2 });
      await session.run('UNWIND range(0, $last) AS i MATCH (a:XMaker {makerId: \'m\' + toString(i)}), (b:XMaker {makerId: \'m\' + toString(i + 1)}) CREATE (a)-[:KNOWS {linkId: \'k\' + toString(i)}]->(b)', { last: N });
      await session.run('UNWIND range(0, $last) AS i MATCH (a:XMaker {makerId: \'m\' + toString(i)}), (b:XMaker {makerId: \'m\' + toString(i + 2)}) CREATE (a)-[:PAID {amount: 1}]->(b), (a)-[:PAID {amount: 2}]->(b)', { last: N });
      await session.run('CREATE INDEX x_desk FOR (n:XDesk) ON (n.deskId)');
      await session.run('UNWIND range(0, $last) AS i MATCH (a:XMaker {makerId: \'m\' + toString(i)}), (b:XMaker {makerId: \'m\' + toString(i + 2)}) CREATE (d:XDesk {deskId: \'d\' + toString(i)}), (a)-[:USES]->(d), (b)-[:USES]->(d)', { last: N });
      await session.run('CALL db.awaitIndexes(120)');
    } finally {
      await session.close();
    }
    mapping = load(
      baseSource({
        uri: server.uri,
        auth: { kind: 'basic', username_env: 'DEMO_USER', password_env: 'DEMO_PASSWORD' },
        entities: [
          { type: 'maker', label: 'XMaker', stable_id: 'makerId', title: '{makerName}', pii: [{ property: 'makerName', class: 'name' }] },
          { type: 'vault', label: 'XVault', stable_id: 'vaultId' },
          { type: 'desk', label: 'XDesk', stable_id: 'deskId' },
        ],
        relationships: [
          { type: 'KNOWS', from: 'maker', to: 'maker', stable_id: 'linkId' },
          { type: 'PAID', from: 'maker', to: 'maker' },
          { type: 'USES', from: 'maker', to: 'desk' },
        ],
        derived: [{ id: 'shared-desk', from: 'maker', to: 'maker', via: ['USES', 'desk', 'USES'], rule_version: 1 }],
      }),
    );
    executor = createNeo4jExecutor({ sources: mapping.sources, env: { DEMO_USER: 'neo4j', DEMO_PASSWORD: server.password }, logger });
  }, 600_000);

  afterAll(async () => {
    try {
      writeFileSync(RECORD ?? '/dev/null', `${lines.join('\n')}\n`);
      await executor?.close();
    } finally {
      await server?.stop();
    }
  });

  /** One person's read of one run through the result route, over the real gate, read service and check. */
  async function measure(keys: readonly string[], hidden: Hidden, timeoutMs: number | undefined) {
    const declaredTypesOf = () => ({ entityTypes: new Set(['maker', 'vault', 'desk']), relationshipTypes: new Set(['KNOWS', 'PAID', 'USES']) });
    const base = communitySeams();
    // a signed-in person's version: under the one of no sign-in the stored check asks nothing and reads nothing
    const restricting = restrictingPolicy({ [PRINCIPAL.id]: hidden });
    const decidePerson = restricting.decidePerson?.bind(restricting);
    const decideSource = restricting.decideSource?.bind(restricting);
    if (decidePerson === undefined || decideSource === undefined) throw new Error('the restricting policy decides the person and the source');
    const policy: typeof restricting = {
      ...restricting,
      decidePerson: async (asked) => {
        const decision = await decidePerson(asked);
        return decision.allowed ? { ...decision, policyVersion: 'investigator.g0' } : decision;
      },
      decideSource: async (asked) => {
        const decision = await decideSource(asked);
        return decision.allowed ? { ...decision, policyVersion: `investigator.g0.s${decision.sensitiveGrant ? 1 : 0}.m${decision.maskSensitive ? 1 : 0}` } : decision;
      },
    };
    const restricted = hidden.entityTypes !== undefined;
    const { gate } = assembleGate({ mapping, seams: { policy, coordinator: base.coordinator, audit: base.audit, readAudit: base.readAudit }, executor, logger, clock: () => Date.now(), declaredTypesOf, referenceKeys: TEST_REFERENCE_KEYS });
    const limiter = createRequestLimiter();
    const access = createSourceAccess({ mapping, seams: { policy, audit: base.audit }, durableAudit: base.audit, declaredTypesOf, logger, limiter });
    let admissions = 0;
    const counting: typeof access = { ...access, requireView: (asked) => (asked.rate === 'count' && admissions++, access.requireView(asked)), require: (asked) => (asked.rate === 'count' && admissions++, access.require(asked)) };
    const inner = createReadRefsService({ gate, access: counting, audit: base.audit, logger });
    const found = { reads: 0, nodes: 0, edges: 0, missing: 0 };
    const readRefs: ReadRefsService = {
      read: async (call) => {
        const answer = await inner.read(call);
        found.reads += 1;
        found.nodes += answer.nodes.length;
        found.edges += answer.edges.length;
        found.missing += answer.missing.entities.length + answer.missing.edges.length;
        return answer;
      },
    };
    const investigations = { stored: () => Promise.resolve({ investigation: { sourceId: 'demo', sourceState: 'available' } }) } as unknown as InvestigationService;
    const under = (await access.requireView({ traceId: 't', principal: PRINCIPAL, sourceId: 'demo', auditAction: 'source.read' })).policyVersion;
    const scope = { status: 'ok' as const, scope: { sourceId: 'demo', mask: false, policyVersion: under, mappingVersion: 'm1' } };

    const store = createMemoryAgentRunStore();
    const sink = { record: async () => undefined } as unknown as AuditSink;
    const agent = createAgentRuns({
      store,
      durable: () => sink,
      queue: () => undefined,
      resolveScope: () => Promise.resolve(scope),
      createDispatch: () => ({ run: async () => ({ text: 'ok', stepId: 's1', outcome: 'ok' as const, entry: { tool: 't', kind: 'read' as const, coverage: [], cost: { reads: 1, pages: 0, rows: 2, timeMs: 0 }, references: [...keys] } }), counts: () => ({ steps: 1, rows: 2, reads: 1, reached: undefined }), takeFailedStep: () => undefined }),
      limits: DEFAULT_RUN_LIMITS,
      runEvents: async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 }),
    });
    const started = await agent.start({
      request: { principalId: PRINCIPAL.id, principalRole: 'investigator', previewOn: true, traceId: 't', audit: sink } as never,
      investigationId: INVESTIGATION,
      descriptor: { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }] },
      plan: async (run) => {
        await run.step('look', { callId: 'c', name: 'tool', args: {} } as never);
        return 'finished';
      },
    });
    if (!started.ok) throw new Error('start');
    await started.settled;

    const coverage = createCoverageService({ access: counting, verdicts: NO_DEGREE_VERDICTS, audit: base.audit, logger });
    const shownReader = createShownReader({ access: counting, readRefs, coverage, limits: { ...DEFAULT_SHOWN_LIMITS, maxEntities: Number.MAX_SAFE_INTEGER, maxRelationships: Number.MAX_SAFE_INTEGER, maxAggregates: Number.MAX_SAFE_INTEGER } });
    const context = { traceId: 't', principal: PRINCIPAL, signal: new AbortController().signal };
    const readElements = createElementsReader({ shownReader, investigations, access: counting, mapping, ...context });
    const checkStored = createStoredCheck({ investigations, access: counting, readRefs, ...(timeoutMs === undefined ? {} : { timeoutMs }) })(context);
    const route = createAgentRunResultRoute({ durable: () => ({ record: async () => undefined }) as never, readRecord: createRunRecordReader({ store, resolveScope: () => Promise.resolve(scope), planVersion: 'plan.1' }), bounds: { hops: 2, windowsDays: [90] } });
    const request = {
      principalId: PRINCIPAL.id,
      principalRole: 'investigator',
      traceId: 't',
      params: { id: INVESTIGATION, runId: started.runId },
      investigation: { id: INVESTIGATION, sourceId: 'demo' },
      audit: sink,
      checkStored,
      readElements,
      sourceGranted: async () => true,
      hiddenTypes: () => (restricted ? { entityTypes: ['vault'], relationshipTypes: [] } : undefined),
    } as unknown as ExtensionRequest;

    admissions = 0;
    const from = performance.now();
    let outcome = 'delivered';
    try {
      await route.handler(request);
    } catch (error) {
      const refusal = error as { code?: string; details?: unknown; reason?: string };
      outcome = `${refusal.code ?? (error as Error).message} ${JSON.stringify(refusal.details ?? refusal.reason ?? '')}`;
    }
    const ms = performance.now() - from;
    limiter.close();
    return { ms, outcome, admissions, under, ...found };
  }

  it.each(MIXES)('measures %s', async (label, keys) => {
    for (const [person, hidden] of [['restricted', { entityTypes: ['vault'] }], ['unrestricted', {}]] as const) {
      const runs = [];
      for (let at = 0; at < 3; at += 1) runs.push(await measure(keys, hidden, undefined));
      let line = `${label} | ${person} | ${runs.map((run) => `${run.ms.toFixed(0)} ms ${run.outcome}`).join(' ; ')} | reads ${runs.at(-1)?.reads} admissions ${runs.at(-1)?.admissions} nodes ${runs.at(-1)?.nodes} edges ${runs.at(-1)?.edges} missing ${runs.at(-1)?.missing} | under ${runs.at(-1)?.under}`;
      if (person === 'restricted' && runs.some((run) => run.outcome !== 'delivered')) {
        const whole = await measure(keys, hidden, 600_000);
        line += ` | with no 30 s deadline: ${whole.ms.toFixed(0)} ms ${whole.outcome} reads ${whole.reads}`;
      }
      lines.push(line);
      process.stderr.write(`${line}\n`);
      // a figure for a path that read nothing measures nothing
      for (const run of runs) expect(run.reads).toBeGreaterThan(0);
      // the largest result a run can keep is delivered inside the deadline, on one admission
      if (person === 'restricted') for (const run of runs) expect(run).toMatchObject({ outcome: 'delivered', admissions: 1, missing: 0 });
    }
  }, 900_000);
});
