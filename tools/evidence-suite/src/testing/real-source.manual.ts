import { readFileSync, rmSync, statSync } from 'node:fs';
import { cpus, arch, platform, release } from 'node:os';
import { performance } from 'node:perf_hooks';
import { evidencePackCreatedSchema, expandResponseSchema, openInvestigationResponseSchema, type ProfileExtension } from '@neburyx/contracts';
import { createCaptureRoute } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testPublicKeyPem, testSigner } from '@neburyx/ee-evidence/testing';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import { it } from 'vitest';
import { buildApp } from '../../../../services/api/src/app.js';
import { MAX_EXPORT_AGGREGATES, MAX_EXPORT_ENTITIES, MAX_EXPORT_RELATIONSHIPS } from '../../../../services/api/src/exports/limits.js';
import { createLogger } from '../../../../services/api/src/logger.js';
import { createSourceGate } from '../../../../services/api/src/gate/source-gate.js';
import { loadMappingFile } from '../../../../services/api/src/mapping/load.js';
import { communitySeams } from '../../../../services/api/src/seams/community-seams.js';
import { memoryAppStore } from '../../../../services/api/src/testing/app-store.js';
import { TEST_REFERENCE_KEYS } from '../../../../services/api/src/testing/gate.js';
import { runVerifier, textOf } from './pack-tools.js';
import { makeWebRoot } from '../../../../services/api/src/testing/web-root.js';

const MAPPING_VARIABLE = 'NEBURYX_MEASURE_MAPPING';
const ENV_FILE_VARIABLE = 'NEBURYX_MEASURE_ENV_FILE';
const SOURCE_VARIABLE = 'NEBURYX_MEASURE_SOURCE';
const RUNS = 3;
const MAX_EXPANSIONS = 120;

const required = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
};

/** `NAME=value` lines of the env file the mapping's logins are in; no value is printed or kept anywhere else. */
function loginsFrom(path: string): Record<string, string> {
  if ((statSync(path).mode & 0o077) !== 0) throw new Error(`${ENV_FILE_VARIABLE}: the file is readable by others`);
  const logins: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) logins[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return logins;
}

const SEARCH_VARIABLE = 'NEBURYX_MEASURE_SEARCH';

/** The first entity a search for `NEBURYX_MEASURE_SEARCH` (2 or more characters a stable ID or title starts with; '10' by default) finds. */
async function anchorFromSearch(app: Awaited<ReturnType<typeof buildApp>>, sourceId: string): Promise<{ sourceId: string; entityType: string; stableId: string }> {
  const response = await app.inject({ method: 'POST', url: '/v1/search/entities', payload: { sourceId, text: process.env[SEARCH_VARIABLE] ?? '10', typeahead: true } });
  const found = firstEntityRef(response.json());
  if (found === undefined) throw new Error(`the search answered ${String(response.statusCode)}${response.statusCode === 200 ? ' and found no entity' : ` ${(response.json() as { error?: { code?: string } }).error?.code ?? ''}`}; set ${SEARCH_VARIABLE} to a text an entity starts with`);
  return { sourceId, ...found };
}

function firstEntityRef(value: unknown): { entityType: string; stableId: string } | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const ref = (value as { ref?: { entityType?: unknown; stableId?: unknown } }).ref;
  if (typeof ref?.entityType === 'string' && typeof ref.stableId === 'string') return { entityType: ref.entityType, stableId: ref.stableId };
  for (const child of Object.values(value)) {
    const found = firstEntityRef(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

const refKey = (ref: { entityType: string; stableId: string }): string => `${ref.entityType}\u0000${ref.stableId}`;

/** By hand, against a source of your own, read-only: a capture of a view as near the three limits as the source allows, timed. Prints times, sizes and counts only. */
it('measures a capture against a real source', async () => {
  const mapping = loadMappingFile(required(MAPPING_VARIABLE));
  const wanted = process.env[SOURCE_VARIABLE];
  const source = wanted === undefined || wanted === '' ? mapping.sources[0] : mapping.sources.find((candidate) => candidate.id === wanted);
  if (source === undefined) throw new Error('the mapping has no such source');
  const webRoot = makeWebRoot();
  const store = createStubEvidencePackStore();
  const defaults = communitySeams();
  const parts = createSourceGate({ mapping, env: loginsFrom(required(ENV_FILE_VARIABLE)), seams: { policy: defaults.policy, coordinator: defaults.coordinator, audit: defaults.audit, readAudit: defaults.readAudit }, logger: { warn: () => undefined } });
  const extension: ProfileExtension = {
    name: 'evidence',
    routeGroups: [{ routes: [createCaptureRoute({ current: () => ({ ready: true, store, signer: testSigner }), audit: () => checkedAuditSink({ record: () => Promise.resolve() }) })] }],
  };
  const appStore = memoryAppStore();
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: appStore, mapping, gate: parts.gate, seams: defaults, referenceKeys: TEST_REFERENCE_KEYS, extension, previewOn: true });
  await appStore.syncSources(mapping.sources);
  try {
    const anchor = source.demoCase === undefined ? await anchorFromSearch(app, source.id) : { sourceId: source.id, entityType: source.demoCase.entityType, stableId: source.demoCase.stableId };
    const opened = await app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: source.id, entity: anchor } });
    const investigation = openInvestigationResponseSchema.parse(opened.json()).investigation;

    const nodes = new Map<string, typeof anchor>([[refKey(anchor), anchor]]);
    const edges: { ref: Record<string, unknown>; from: { entityType: string; stableId: string }; to: { entityType: string; stableId: string } }[] = [];
    const queue = [anchor];
    const neighborTypesOf = (entityType: string): string[] => [...new Set(source.relationships.flatMap((relationship) => (relationship.from === entityType ? [relationship.to] : relationship.to === entityType ? [relationship.from] : [])))];
    for (let expansions = 0; expansions < MAX_EXPANSIONS && queue.length > 0 && nodes.size < MAX_EXPORT_ENTITIES; expansions += 1) {
      const next = queue.shift();
      if (next === undefined) break;
      if (neighborTypesOf(next.entityType).length === 0) continue;
      const response = await app.inject({ method: 'POST', url: '/v1/graph/expand', payload: { sourceId: source.id, ref: { entityType: next.entityType, stableId: next.stableId }, neighborTypes: neighborTypesOf(next.entityType) } });
      if (response.statusCode !== 200) {
        process.stdout.write(`expand answered ${String(response.statusCode)} ${JSON.stringify((response.json() as { error?: { message?: string; details?: unknown } }).error?.message)}\n`);
        continue;
      }
      const page = expandResponseSchema.parse(response.json());
      for (const node of page.nodes) {
        const key = refKey(node.ref);
        if (!nodes.has(key) && nodes.size < MAX_EXPORT_ENTITIES) {
          const added = { sourceId: source.id, entityType: node.ref.entityType, stableId: node.ref.stableId };
          nodes.set(key, added);
          queue.push(added);
        }
      }
      for (const edge of page.edges) edges.push({ ref: edge.ref as Record<string, unknown>, from: edge.from, to: edge.to });
    }
    const inView = (end: { entityType: string; stableId: string }): boolean => nodes.has(refKey(end));
    const usable = edges.filter((edge) => inView(edge.from) && inView(edge.to));
    const seen = new Set<string>();
    const unique = usable.filter((edge) => !seen.has(JSON.stringify(edge.ref)) && seen.add(JSON.stringify(edge.ref)));
    const stored = unique.filter((edge) => 'stableId' in edge.ref).slice(0, MAX_EXPORT_RELATIONSHIPS).map((edge) => edge.ref);
    const aggregates = unique.filter((edge) => 'aggregate' in edge.ref).slice(0, MAX_EXPORT_AGGREGATES).map((edge) => edge.ref);
    const view = { entities: [...nodes.values()].map((node) => ({ sourceId: source.id, entityType: node.entityType, stableId: node.stableId })), edges: stored, aggregates };

    const rows: string[] = [];
    let last: { zipBytes: number; counts: unknown; readLines: number } | undefined;
    for (let run = 1; run <= RUNS; run += 1) {
      const start = performance.now();
      const response = await app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { 'content-type': 'application/json', 'idempotency-key': `real-source-run-${String(run).padStart(8, '0')}-abc` }, payload: JSON.stringify(view) });
      const requestMs = performance.now() - start;
      if (response.statusCode !== 201) throw new Error(`the capture answered ${String(response.statusCode)}${response.statusCode === 400 ? ` ${JSON.stringify((response.json() as { error?: { details?: unknown } }).error?.details)}` : ''}`);
      const created = evidencePackCreatedSchema.parse(response.json());
      const bytes = (await store.read(created.packId))?.bytes ?? new Uint8Array();
      const verifyStart = performance.now();
      const verdict = await runVerifier(bytes, testPublicKeyPem);
      const verifyMs = performance.now() - verifyStart;
      rows.push(`| ${String(run)} | ${requestMs.toFixed(0)} | ${verifyMs.toFixed(1)} | ${verdict.exit === 0 ? 'passes' : 'FAILS'} |`);
      const manifest = JSON.parse(textOf(bytes, 'manifest.json')) as { counts: unknown };
      last = { zipBytes: bytes.byteLength, counts: manifest.counts, readLines: textOf(bytes, 'queries.jsonl').trim().split('\n').length };
    }
    process.stdout.write(
      [
        '',
        `machine: ${platform()} ${release()} ${arch()}, ${cpus()[0]?.model ?? 'unknown CPU'} x ${String(cpus().length)}, Node ${process.version}`,
        `view: ${String(view.entities.length)} entities, ${String(view.edges.length)} stored relationships, ${String(view.aggregates.length)} aggregates (limits ${String(MAX_EXPORT_ENTITIES)}, ${String(MAX_EXPORT_RELATIONSHIPS)}, ${String(MAX_EXPORT_AGGREGATES)})`,
        `manifest counts: ${JSON.stringify(last?.counts)}; read lines in queries.jsonl: ${String(last?.readLines)}; zip: ${String(last?.zipBytes)} bytes`,
        '| run | capture request (ms) | verify-pack (ms) | verdict |',
        '|---|---|---|---|',
        ...rows,
        '',
      ].join('\n'),
    );
  } finally {
    await app.close();
    await parts.close();
    rmSync(webRoot, { recursive: true, force: true });
  }
}, 600_000);
