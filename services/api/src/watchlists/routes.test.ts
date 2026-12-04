import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { watchlistsResponseSchema } from '@neburyx/contracts';
import pino from 'pino';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp, registeredRoutesOf } from '../app.js';
import { IDENTIFIERS_OF_THE_FIXTURE, NAMES_OF_THE_FIXTURE, fixtureList, makeWatchlistsFolder, removeWatchlistsFolders, sha256Of } from '../testing/watchlists.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeWebRoot } from '../testing/web-root.js';
import { watchlistLogFields } from './log-fields.js';
import { loadWatchlists } from './load.js';
import type { WatchlistRegistry } from './registry.js';

const webRoot = makeWebRoot();
afterAll(() => {
  rmSync(webRoot, { recursive: true, force: true });
  removeWatchlistsFolders();
});

const text = JSON.stringify(fixtureList());
const loaded = loadWatchlists(makeWatchlistsFolder({ 'a-list.json': text, 'unapproved.json': JSON.stringify(fixtureList('unapproved-list')) }, ['a-list.json']));

function appWith(watchlists?: WatchlistRegistry): ReturnType<typeof buildApp> {
  return buildApp({ webRoot, logger: pino({ level: 'silent' }), store: memoryAppStore(), ...(watchlists === undefined ? {} : { watchlists }) });
}

describe('GET /v1/watchlists', () => {
  it('answers 400 INVALID_REQUEST to a query string', async () => {
    const response = await (await appWith(loaded.registry)).inject({ method: 'GET', url: '/v1/watchlists?listId=invented-list' });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'INVALID_REQUEST' } });
  });

  it('returns exactly the list ID, version, provenance, SHA-256 and an exact entry count of the approved list, and no entry', async () => {
    const response = await (await appWith(loaded.registry)).inject({ method: 'GET', url: '/v1/watchlists' });
    expect(response.statusCode).toBe(200);
    expect(watchlistsResponseSchema.parse(response.json())).toEqual({
      items: [{ listId: 'invented-list', version: 'v1', provenance: { source: 'An invented list for tests', publishedAt: '2026-01-15' }, sha256: sha256Of(text), entryCount: { quality: 'exact', value: 2, scope: 'entries in the list' } }],
    });
    for (const value of [...NAMES_OF_THE_FIXTURE, ...IDENTIFIERS_OF_THE_FIXTURE, 'e1', 'unapproved']) expect(response.body).not.toContain(value);
  });

  it('does not offer a list file that has no entry in the approval file', async () => {
    const response = await (await appWith(loaded.registry)).inject({ method: 'GET', url: '/v1/watchlists' });
    expect(watchlistsResponseSchema.parse(response.json()).items.map((item) => item.listId)).toEqual(['invented-list']);
    expect(loaded.ignoredFiles).toBe(1);
  });

  it.each([
    ['no registry', undefined],
    ['a registry with no list', loadWatchlists(makeWatchlistsFolder({})).registry],
  ])('returns an empty list with %s', async (_label, registry) => {
    const response = await (await appWith(registry)).inject({ method: 'GET', url: '/v1/watchlists' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ items: [] });
  });

  it('is registered under /v1/ and declares the permission principal', async () => {
    const declared = new Map(registeredRoutesOf(await appWith()).map((route) => [`${route.method} ${route.url}`, route.permission]));
    expect(declared.get('GET /v1/watchlists')).toBe('principal');
  });
});

describe('the entries of an approved list', () => {
  it('are read through entriesOf only: the route, the start-up line and every other production file leave it alone', async () => {
    const calls: string[] = [];
    const watching: WatchlistRegistry = { summaries: loaded.registry.summaries, entriesOf: (listId) => (calls.push(listId), loaded.registry.entriesOf(listId)) };
    await (await appWith(watching)).inject({ method: 'GET', url: '/v1/watchlists' });
    const fields = watchlistLogFields(watching, 1);
    expect(calls).toEqual([]);
    expect(JSON.stringify(fields)).not.toContain(NAMES_OF_THE_FIXTURE[0]);
    expect(fields).toMatchObject({ ignoredFiles: 1 });

    const root = join(import.meta.dirname, '..');
    const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(folder, entry.name)) : [join(folder, entry.name)]));
    const users = files(root)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !relative(root, file).startsWith('testing'))
      .filter((file) => readFileSync(file, 'utf8').includes('entriesOf'))
      .map((file) => relative(root, file));
    expect(users).toEqual(['watchlists/capability.ts', 'watchlists/registry.ts']);
  });
});
