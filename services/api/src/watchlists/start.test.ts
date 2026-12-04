import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { watchlistsResponseSchema } from '@neburyx/contracts';
import pino from 'pino';
import { z } from 'zod';
import { afterAll, describe, expect, it } from 'vitest';
import { start, type StartIo } from '../start.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeExportDirectory } from '../testing/export-directory.js';
import { createMemoryAuditStore } from '../testing/memory-audit-store.js';
import { IDENTIFIERS_OF_THE_FIXTURE, NAMES_OF_THE_FIXTURE, fixtureList, makeWatchlistsFolder, removeWatchlistsFolders, sha256Of } from '../testing/watchlists.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
const exportDirectory = makeExportDirectory();
const scratch = mkdtempSync(join(tmpdir(), 'nbx-watchlists-start-'));
afterAll(() => {
  rmSync(webRoot, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
  removeWatchlistsFolders();
});

const DATABASE_ENV = { DATABASE_URL: 'postgres://app_user@db.example.test:5432/neburyx' };

function run() {
  const errors: string[] = [];
  const lines: string[] = [];
  const io: StartIo = {
    stderr: { write: (text) => errors.push(text) },
    logger: pino({ level: 'info' }, { write: (chunk: string) => lines.push(chunk) }),
    defaultWebRoot: webRoot,
    defaultExportDirectory: exportDirectory,
    openStore: memoryAppStore,
    openAuditStore: () => createMemoryAuditStore(),
    tasks: [],
    portOverride: 0,
  };
  return { io, errors, lines };
}

const text = JSON.stringify(fixtureList());
const logLineSchema = z.looseObject({ event: z.string().optional() });
const parsedLines = (lines: readonly string[]) => lines.map((line) => logLineSchema.parse(JSON.parse(line)));

describe('a watchlists folder setting that is not fit', () => {
  const file = join(scratch, 'a-file');
  writeFileSync(file, 'x');

  it.each([
    ['relative', 'watchlists/here', 'must be an absolute path'],
    ['missing', join(scratch, 'no-such-folder'), 'does not exist'],
    ['a file and not a folder', file, 'is not a folder'],
  ])('is refused when it is %s: one line, exit code 1', async (_label, folder, problem) => {
    const { io, errors } = run();
    const result = await start({ ...DATABASE_ENV, NEBURYX_WATCHLISTS_FOLDER: folder }, io);
    expect(result.exitCode).toBe(1);
    expect(errors).toEqual([`invalid configuration: NEBURYX_WATCHLISTS_FOLDER ${problem}\n`]);
  });

  it.skipIf(process.getuid?.() === 0)('is refused when the folder cannot be read by this process', async () => {
    const folder = makeWatchlistsFolder({});
    chmodSync(folder, 0o000);
    const { io, errors } = run();
    const result = await start({ ...DATABASE_ENV, NEBURYX_WATCHLISTS_FOLDER: folder }, io);
    chmodSync(folder, 0o700);
    expect(result.exitCode).toBe(1);
    expect(errors).toEqual(['invalid configuration: NEBURYX_WATCHLISTS_FOLDER cannot be read by this process\n']);
  });
});

describe('an approved list that is invalid', () => {
  it.each([
    ['one that does not parse', { 'a-list.json': 'not json at all' }, 'a-list.json is refused: invalid-shape at $'],
    ['one with a repeated entry', { 'a-list.json': JSON.stringify(fixtureList('invented-list', 'v1', { entries: [{ entryId: 'e1', names: ['a b'], identifiers: [] }, { entryId: 'e1', names: ['c d'], identifiers: [] }] })) }, 'a-list.json is refused: duplicate-entry at'],
  ])('stops the API with one plain line naming the file and the reason: %s', async (_label, files, fragment) => {
    const { io, errors, lines } = run();
    const result = await start({ ...DATABASE_ENV, NEBURYX_WATCHLISTS_FOLDER: makeWatchlistsFolder(files, ['a-list.json']) }, io);
    expect(result.exitCode).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(`invalid watchlists: ${fragment}`);
    expect(errors[0]?.endsWith('\n')).toBe(true);
    expect(lines.join('')).not.toContain('watchlists.loaded');
  });

  it('stops the API when the checksum differs, naming the file and the reason', async () => {
    const { io, errors } = run();
    const folder = makeWatchlistsFolder({ 'a-list.json': text }, [{ file: 'a-list.json', sha256: sha256Of('something else') }]);
    expect((await start({ ...DATABASE_ENV, NEBURYX_WATCHLISTS_FOLDER: folder }, io)).exitCode).toBe(1);
    expect(errors[0]).toContain('a-list.json does not match the SHA-256 in approved-lists.yaml');
  });
});

describe('the watchlists at start', () => {
  it('start with no list and no error when the setting is unset or empty, and the route answers an empty list', async () => {
    for (const env of [DATABASE_ENV, { ...DATABASE_ENV, NEBURYX_WATCHLISTS_FOLDER: '' }]) {
      const { io, errors, lines } = run();
      const result = await start(env, io);
      expect(result.exitCode).toBe(0);
      expect(errors).toEqual([]);
      expect(lines.join('')).not.toContain('watchlists.loaded');
      if ('app' in result) {
        expect((await result.app.inject({ method: 'GET', url: '/v1/watchlists' })).json()).toEqual({ items: [] });
        await result.app.close();
      }
    }
  });

  it('load an approved list, report its provenance, version, SHA-256 and exact count and the ignored files without a name or identifier, and offer it through the route', async () => {
    const { io, errors, lines } = run();
    const folder = makeWatchlistsFolder({ 'a-list.json': text, 'unapproved.json': JSON.stringify(fixtureList('unapproved-list')) }, ['a-list.json']);
    const result = await start({ ...DATABASE_ENV, NEBURYX_WATCHLISTS_FOLDER: folder }, io);
    expect(result.exitCode).toBe(0);
    expect(errors).toEqual([]);
    const logged = parsedLines(lines).find((line) => line.event === 'watchlists.loaded');
    expect(logged).toMatchObject({
      event: 'watchlists.loaded',
      ignoredFiles: 1,
      lists: [{ listId: 'invented-list', version: 'v1', provenance: { source: 'An invented list for tests', publishedAt: '2026-01-15' }, sha256: sha256Of(text), entryCount: { quality: 'exact', value: 2 } }],
    });
    const everything = lines.join('') + errors.join('');
    for (const value of [...NAMES_OF_THE_FIXTURE, ...IDENTIFIERS_OF_THE_FIXTURE, 'unapproved-list']) expect(everything).not.toContain(value);
    if ('app' in result) {
      const response = await result.app.inject({ method: 'GET', url: '/v1/watchlists' });
      expect(watchlistsResponseSchema.parse(response.json()).items.map((item) => item.listId)).toEqual(['invented-list']);
      await result.app.close();
    }
  });
});
