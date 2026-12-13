import { rmSync } from 'node:fs';
import type { PrincipalResolver } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { SYSTEM_PRINCIPAL } from '../gate/system-principal.js';
import { ENTITY_LOAD_ID } from '../gate/templates/entity-load.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, Principal } from '../seams/seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { entityRows } from '../testing/entity-fixtures.js';
import { TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { plainNode } from '../testing/normalize-fixtures.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const personOf = (suffix: string): Principal => ({ id: `0192f000-0000-7000-8000-0000000000${suffix}`, displayName: `Person ${suffix}`, role: 'investigator' });
const FIRST = personOf('a1');
const SECOND = personOf('b2');

const mapping = parseMapping(fileOf(baseSource({ id: 'demo', budgets: { requests_per_minute: 2, user_concurrency: 1, queue_wait_ms: 100 } })), 'neburyx.yaml');

const byCookie: PrincipalResolver = { resolve: async ({ cookie }) => (cookie === 'who=second' ? SECOND : FIRST) };

async function started(hold: Promise<void> = Promise.resolve()) {
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const events: AuditEvent[] = [];
  let loads = 0;
  const executor = new TestExecutor(
    withSchema(
      () => schemaAnswer(onlineIndexesOf(source)),
      async (call) => {
        if (call.templateId === ENTITY_LOAD_ID && (loads += 1) === 1) await hold;
        return entityRows(plainNode(['NodeA'], { id: 'H-1' }));
      },
    ),
  );
  const seams = { ...communitySeams(), principals: byCookie };
  const record = { record: async (event: AuditEvent) => void events.push(event) };
  const parts = testSourceGate(mapping, { executor, seams: { ...seams, audit: record, readAudit: record } });
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: parts.gate, seams: { ...seams, audit: record, readAudit: record } });
  const open = (cookie: string) => app.inject({ method: 'GET', url: '/v1/entities/demo/node_a/H-1', headers: { cookie } });
  return { app, open, events, executor };
}

describe('two people on the same source', () => {
  it('each have their own request allowance, and each read is audited under its own person', async () => {
    const { app, open, events } = await started();
    expect((await open('who=first')).statusCode).toBe(200);
    expect((await open('who=first')).statusCode).toBe(200);
    expect((await open('who=first')).statusCode).toBe(429);
    expect((await open('who=second')).statusCode).toBe(200);
    const byPeople = events.filter((event) => event.actorId !== SYSTEM_PRINCIPAL.id);
    expect(new Set(byPeople.map((event) => event.actorId))).toEqual(new Set([FIRST.id, SECOND.id]));
    expect(byPeople.at(-1)?.actorId).toBe(SECOND.id);
    await app.close();
  });

  it('each have their own read slots', async () => {
    let release = () => {};
    const { app, open, executor } = await started(new Promise<void>((resolve) => (release = resolve)));
    const held = open('who=first');
    await expect.poll(() => executor.calls.some((call) => call.templateId === ENTITY_LOAD_ID)).toBe(true);
    const busy = await open('who=first');
    expect(busy.json().error.code).toBe('SOURCE_BUSY');
    expect((await open('who=second')).statusCode).toBe(200);
    release();
    expect((await held).statusCode).toBe(200);
    await app.close();
  });
});
