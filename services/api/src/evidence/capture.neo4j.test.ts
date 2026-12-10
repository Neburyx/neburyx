import { rmSync } from 'node:fs';
import { evidencePackCreatedSchema, openInvestigationResponseSchema, packQueryLineSchema, type AuditEvent, type ProfileExtension } from '@neburyx/contracts';
import { createCaptureRoute, readPack, verifyPack } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testPublicKeyPem, testSigner } from '@neburyx/ee-evidence/testing';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createSourceGate, type SourceGate } from '../gate/source-gate.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { envFor, NEO4J_SERIES, runAdmin, runAll, sourceFor, startNeo4j, type RunningNeo4j } from '../testing/neo4j-server.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
let server: RunningNeo4j;
let parts: SourceGate;
let app: Awaited<ReturnType<typeof buildApp>>;
const store = createStubEvidencePackStore();
const events: AuditEvent[] = [];

const entities = [
  { type: 'maker', label: 'XMaker', stable_id: 'makerId' },
  { type: 'tool', label: 'XTool', stable_id: 'toolId' },
];
const relationships = [{ type: 'USES_TOOL', from: 'maker', to: 'tool', stable_id: 'useId' }];
const end = (entityType: string, stableId: string) => ({ sourceId: 'graph', entityType, stableId });
const json = { 'content-type': 'application/json' };

beforeAll(async () => {
  server = await startNeo4j();
  await runAdmin(server, 'CREATE CONSTRAINT x_maker FOR (n:XMaker) REQUIRE n.makerId IS UNIQUE');
  await runAdmin(server, 'CREATE INDEX x_tool FOR (n:XTool) ON (n.toolId)');
  await runAdmin(server, 'CREATE INDEX x_use FOR ()-[r:USES_TOOL]-() ON (r.useId)');
  await runAdmin(server, "CREATE (:XMaker {makerId: 'a1'}), (:XMaker {makerId: 'a2'}), (:XTool {toolId: 'd1'})");
  await runAdmin(server, "UNWIND [['a1', 'd1'], ['a2', 'd1']] AS pair MATCH (a:XMaker {makerId: pair[0]}), (d:XTool {toolId: pair[1]}) CREATE (a)-[:USES_TOOL {useId: pair[0] + pair[1]}]->(d)");
  await runAdmin(server, 'CALL db.awaitIndexes(120)');
  const mapping = { sources: [sourceFor(server, { entities, relationships })] };
  const defaults = communitySeams();
  parts = createSourceGate({ mapping, env: envFor(server), seams: { policy: defaults.policy, coordinator: defaults.coordinator, audit: defaults.audit, readAudit: defaults.readAudit }, logger: { warn: () => undefined } });
  const extension: ProfileExtension = {
    name: 'evidence',
    routeGroups: [{ routes: [createCaptureRoute({ current: () => ({ ready: true, store, signer: testSigner }), audit: () => ({ record: (event) => (events.push(event), Promise.resolve()) }) })] }],
  };
  const appStore = memoryAppStore();
  app = await buildApp({ webRoot, logger: pino({ level: 'silent' }), store: appStore, mapping, gate: parts.gate, seams: defaults, referenceKeys: TEST_REFERENCE_KEYS, extension, previewOn: true });
  await appStore.syncSources(mapping.sources);
}, 600_000);

afterAll(async () => {
  await runAll([() => app?.close(), () => parts?.close(), () => server?.stop()]);
  rmSync(webRoot, { recursive: true, force: true });
});

describe(`a capture against a real source, on ${NEO4J_SERIES}`, () => {
  it('stores a pack that verifies, whose manifest holds the server\'s version and a bookmark the driver returned', async () => {
    const opened = await app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'graph', entity: end('maker', 'a1') } });
    const investigation = openInvestigationResponseSchema.parse(opened.json()).investigation;
    const response = await app.inject({
      method: 'POST',
      url: `/v1/investigations/${investigation.id}/evidence-packs`,
      headers: { ...json, 'idempotency-key': 'capture-neo4j-00000001-abc' },
      payload: JSON.stringify({ entities: [end('maker', 'a1'), end('maker', 'a2'), end('tool', 'd1')], edges: [{ sourceId: 'graph', type: 'USES_TOOL', from: 'maker', to: 'tool', stableId: 'a1d1' }] }),
    });
    expect(response.statusCode).toBe(201);
    const created = evidencePackCreatedSchema.parse(response.json());
    const bytes = (await store.read(created.packId))?.bytes ?? new Uint8Array();
    expect(verifyPack(bytes, testPublicKeyPem)).toMatchObject({ ok: true });
    const files = new Map(readPack(bytes).files.map((file) => [file.name, Buffer.from(file.bytes).toString('utf8')]));
    const manifest = JSON.parse(files.get('manifest.json') ?? '') as { sourceReadContext: { database: string; serverVersion: string; bookmarks: string[] }; counts: { nodes: number; edges: number } };
    expect(manifest.counts).toMatchObject({ nodes: 3, edges: 1 });
    expect(manifest.sourceReadContext.database).toBe(server.database);
    const tag = server.image.split(':')[1] ?? '';
    expect(manifest.sourceReadContext.serverVersion).toContain(tag);
    expect(manifest.sourceReadContext.bookmarks.length).toBeGreaterThan(0);
    expect(manifest.sourceReadContext.bookmarks.every((bookmark) => bookmark.length > 0)).toBe(true);
    const queries = (files.get('queries.jsonl') ?? '').trim().split('\n').map((line) => packQueryLineSchema.parse(JSON.parse(line)));
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.every((query) => !query.partial)).toBe(true);
    expect(events).toHaveLength(1);
  });
});
