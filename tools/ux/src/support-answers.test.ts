import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serveOptions, type ServeMode } from './serve-options.ts';
import { createSupportServer } from './support-server.ts';

/** The answers the existing support servers give, recorded once; a server added beside them must leave every one as it was. Set RECORD_SUPPORT_ANSWERS=1 to write them again. */
const RECORDED = new URL('../fixtures/support-answers.json', import.meta.url);

interface Asked {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly body?: unknown;
}

const FIRST_TYPE: string = (JSON.parse(readFileSync(new URL('../fixtures/profile.json', import.meta.url), 'utf8')) as { entityTypes: { type: string }[] }).entityTypes[0]?.type ?? '';

const asked = (sources: readonly string[]): readonly Asked[] => [
  { method: 'GET', path: '/healthz' },
  { method: 'GET', path: '/v1/me' },
  { method: 'GET', path: '/v1/me/preferences' },
  { method: 'GET', path: '/v1/sources' },
  { method: 'GET', path: '/v1/ai/status' },
  { method: 'GET', path: '/v1/investigations' },
  ...sources.flatMap((source): Asked[] => [
    { method: 'GET', path: `/v1/sources/${source}/profile` },
    { method: 'GET', path: `/v1/templates?sourceId=${source}` },
    { method: 'GET', path: `/v1/patterns?sourceId=${source}` },
    { method: 'POST', path: '/v1/search/entities', body: { sourceId: source, text: 'pii' } },
    { method: 'POST', path: '/v1/graph/read-refs', body: { sourceId: source, entities: [{ sourceId: source, entityType: FIRST_TYPE, stableId: '0001' }, { sourceId: source, entityType: FIRST_TYPE, stableId: 'pii-1' }], edges: [], aggregates: [], derived: [] } },
    { method: 'POST', path: '/v1/graph/read-refs', body: { sourceId: source, mask: true, entities: [{ sourceId: source, entityType: FIRST_TYPE, stableId: 'pii-1' }], edges: [], aggregates: [], derived: [] } },
  ]),
];

const MODES: readonly { readonly name: string; readonly mode: ServeMode; readonly sources: readonly string[] }[] = [
  { name: 'banking', mode: '', sources: ['banking-demo'] },
  { name: 'two sources', mode: 'two-sources', sources: ['banking-demo', 'claims-demo', 'restricted-demo'] },
];

let folder = '';
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'support-answers-'));
  writeFileSync(join(folder, 'index.html'), '<!doctype html><title>web</title>');
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

async function answersOf(mode: ServeMode, sources: readonly string[]): Promise<readonly string[]> {
  const server: Server = createSupportServer(serveOptions(folder, mode));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the server is not listening on a port');
  try {
    const answers: string[] = [];
    for (const { method, path, body } of asked(sources)) {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) });
      answers.push(`${method} ${path} → ${response.status} ${(await response.text()).replace(/"traceId":"[^"]*"/g, '"traceId":"…"')}`);
    }
    return answers;
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
}

describe('the answers of the existing support servers', () => {
  it('are, request by request, the ones recorded before any server was added beside them', async () => {
    const now = Object.fromEntries(await Promise.all(MODES.map(async ({ name, mode, sources }) => [name, await answersOf(mode, sources)] as const)));
    if (process.env['RECORD_SUPPORT_ANSWERS'] === '1' || !existsSync(RECORDED)) writeFileSync(RECORDED, `${JSON.stringify(now, null, 2)}\n`);
    expect(now).toEqual(JSON.parse(readFileSync(RECORDED, 'utf8')));
  });
});
