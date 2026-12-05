import { createHash, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { Neo4jContainer, type StartedNeo4jContainer } from '@testcontainers/neo4j';
import { startWithRetry } from '@neburyx/test-containers';
import type { AskFolder, AskIntent, AskRun } from '@neburyx/contracts';
import neo4j, { type Driver } from 'neo4j-driver';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFileQueryRunner } from '../ask/file-query-run.js';
import { createAskRunnerFactory, type AskRunnerServices } from '../ask/ask-runner.js';
import { RequestCancelled } from '../errors.js';
import { communitySeams } from '../seams/community-seams.js';
import { CANCEL_GRACE_MS, describeObservation, LIST_INTERVAL_MS, observeCancel, type ReadEnd } from '../testing/benchmark/cancel.js';
import { summarize } from '../testing/benchmark/stats.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { baseSource, firstSource, load } from '../testing/mapping.js';
import { fileQueryDepsOf } from './file-query.js';
import { createSourceGate, type SourceGate } from './source-gate.js';

const IMAGE = 'neo4j:5.26';
const STARTUP_LIMIT_MS = 240_000;
const USER = 'neo4j';
const PASSWORD = randomUUID();
const TIMEOUT_MS = 5000;
const ITEMS = 3000;
/** Aborted reads of the stop-time measurement. */
const ATTEMPTS = 20;
/** Long enough after the abort for a read that the abort had stopped to be gone, short of the source's timeout. */
const AFTER_ABORT_MS = 1500;
const POLL_MS = LIST_INTERVAL_MS;

const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
/** A read slow by design: three nodes at a time over 3,000 items, which no value of the test satisfies; only the source's timeout ends it. A constant of the test, never a value a caller gives. */
const SLOW_TEXT = 'MATCH (a:Item), (b:Item), (c:Item) WHERE a.n + b.n + c.n = toInteger($total) RETURN a';
const SLOW: AskIntent = { name: 'slow-read', parameters: ['total'], kind: 'query', query: { text: SLOW_TEXT, sha256: sha(SLOW_TEXT) } };
const folder: AskFolder = { sourceIds: ['graph'], source: () => ({ classification: { text: '', sha256: '' }, intents: [SLOW] }), intent: (_sourceId, name) => (name === SLOW.name ? SLOW : undefined) };

let container: StartedNeo4jContainer;
let admin: Driver;
let sourceGate: SourceGate;
let sequence = 0;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function listed(traceId: string): Promise<boolean> {
  const session = admin.session({ database: 'system' });
  try {
    const result = await session.run("SHOW TRANSACTIONS YIELD metaData, database WHERE metaData.traceId = $traceId AND database = 'neo4j' RETURN count(*) AS listed", { traceId });
    return neo4j.integer.toNumber(result.records[0]?.get('listed')) > 0;
  } finally {
    await session.close();
  }
}

async function untilListed(traceId: string, limitMs: number): Promise<boolean> {
  const until = performance.now() + limitMs;
  while (performance.now() < until) {
    if (await listed(traceId)) return true;
    await wait(POLL_MS);
  }
  return false;
}

const unused = (): never => {
  throw new Error('the slow read is a file query; no other service is used');
};

/** The runner of one request over the real gate, the real executor and the container: the services of the manual routes are not used by a file query. */
function runnerFor(traceId: string, signal?: AbortSignal) {
  const services: AskRunnerServices = {
    templateRuns: { run: unused },
    entities: { read: unused },
    degrees: { preview: unused },
    expansions: { expand: unused },
    derivedNeighbors: { derive: unused },
    edges: { read: unused },
    searching: { search: unused },
    paths: { find: unused },
    savedRuns: { find: unused, run: unused },
    fileQueries: createFileQueryRunner({ gate: sourceGate.gate }),
    mapping: { sources: [] },
  };
  return createAskRunnerFactory(services)({ principal: LOCAL_PRINCIPAL, traceId, ...(signal === undefined ? {} : { signal }) })({ sourceId: 'graph', mask: false });
}

const slowRun = (traceId: string, signal?: AbortSignal): Promise<AskRun> => runnerFor(traceId, signal).run({ fileQuery: { intent: SLOW.name, values: { total: '-1' } } });

beforeAll(async () => {
  container = await startWithRetry((labels) => new Neo4jContainer(IMAGE).withPassword(PASSWORD).withStartupTimeout(STARTUP_LIMIT_MS).withLabels(labels).start());
  admin = neo4j.driver(container.getBoltUri(), neo4j.auth.basic(USER, PASSWORD));
  const session = admin.session({ database: 'neo4j' });
  try {
    await session.run('UNWIND range(1, $count) AS n CREATE (:Item {n: n})', { count: neo4j.int(ITEMS) });
  } finally {
    await session.close();
  }
  const defaults = communitySeams();
  sourceGate = createSourceGate({
    mapping: { sources: [firstSource(load(baseSource({ id: 'graph', uri: container.getBoltUri(), database: 'neo4j', auth: { kind: 'basic', username_env: 'PCC_USER', password_env: 'PCC_PASSWORD' }, entities: [{ type: 'item', label: 'Item', stable_id: 'n' }], relationships: [], budgets: { timeout_ms: TIMEOUT_MS } })))] },
    env: { PCC_USER: USER, PCC_PASSWORD: PASSWORD },
    seams: { policy: defaults.policy, coordinator: defaults.coordinator, audit: defaults.audit, readAudit: defaults.readAudit },
    logger: { warn: () => undefined },
    fileQueries: fileQueryDepsOf(() => folder),
  });
}, STARTUP_LIMIT_MS + 120_000);

afterAll(async () => {
  await sourceGate?.close();
  await admin?.close();
  await container?.stop();
});

/** What a caller does with a read it will not wait for: it is released at its own abort, and the runner is left running (the shape of the adapter's `raceAbort`). */
async function raceAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
    work.catch(() => undefined);
  }
}

/** The recorded reproduction: replaced by the target-behaviour tests of the stories that follow, not kept. */
describe('the finding on the head as it is: a caller that stops waiting leaves the read running on the source', () => {
  it('releases the caller at its abort, and the source still lists the read after it, until the source\'s own timeout ends it', async () => {
    const traceId = `trace-race-${++sequence}`;
    const caller = new AbortController();
    const reading = slowRun(traceId);
    const released = raceAbort(reading, caller.signal).then(() => 'answered', () => 'released');
    expect(await untilListed(traceId, 10_000)).toBe(true);
    const abortedAt = performance.now();
    caller.abort();
    expect(await released).toBe('released');
    await wait(AFTER_ABORT_MS);
    expect(await listed(traceId)).toBe(true);
    const run = await reading;
    // only the gate's own bound ended it, and what it ended with was not returned to the caller
    expect(run).toMatchObject({ status: 'refused', refusal: { code: 'QUERY_TIMEOUT' } });
    expect(performance.now() - abortedAt).toBeGreaterThanOrEqual(AFTER_ABORT_MS);
    expect(await listed(traceId)).toBe(false);
  });

  it('does the same for a caller whose own timer passes a deadline: it is released at the deadline and the source goes on reading', async () => {
    const traceId = `trace-deadline-${++sequence}`;
    const reading = slowRun(traceId);
    expect(await untilListed(traceId, 10_000)).toBe(true);
    const timer = new AbortController();
    setTimeout(() => timer.abort(new Error('deadline')), 200);
    expect(await raceAbort(reading, timer.signal).then(() => 'answered', () => 'released')).toBe('released');
    await wait(AFTER_ABORT_MS);
    expect(await listed(traceId)).toBe(true);
    expect(await reading).toMatchObject({ status: 'refused', refusal: { code: 'QUERY_TIMEOUT' } });
  });
});

describe('the stop time of a read aborted through the request\'s own signal (the path that exists)', () => {
  it(`is measured over ${ATTEMPTS} runs`, async () => {
    const gone: number[] = [];
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      let traceId = '';
      const observation = await observeCancel(
        async (signal) => {
          traceId = `trace-stop-${++sequence}-${Date.now()}`;
          try {
            await slowRun(traceId, signal);
            return 'other' as ReadEnd;
          } catch (error) {
            if (error instanceof RequestCancelled) return 'cancelled' as ReadEnd;
            throw error;
          }
        },
        { isListed: () => listed(traceId), now: () => performance.now(), sleep: wait },
        { appearMs: 10_000, goneMs: TIMEOUT_MS },
      );
      process.stdout.write(`${describeObservation(`slow file query, attempt ${attempt + 1}`, observation)}\n`);
      expect(observation.kind).toBe('gone');
      if (observation.kind === 'gone') gone.push(observation.goneAfterMs);
    }
    const stats = summarize(gone);
    process.stdout.write(`stop time over ${ATTEMPTS} runs on ${IMAGE}: ${JSON.stringify(stats)}\n`);
    expect(Math.max(...gone)).toBeLessThan(CANCEL_GRACE_MS);
  });
});
