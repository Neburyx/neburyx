import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lookupDestinationsResponseSchema } from '@neburyx/contracts';
import pino from 'pino';
import { z } from 'zod';
import { afterAll, describe, expect, it } from 'vitest';
import { start, type StartIo } from '../start.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeExportDirectory } from '../testing/export-directory.js';
import { LOOKUP_HOST, LOOKUP_MAPPING_TEXT, destinationOf, lookupFileText, makeLookupFile, removeLookupFolders } from '../testing/lookup.js';
import { createMemoryAuditStore } from '../testing/memory-audit-store.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
const exportDirectory = makeExportDirectory();
const scratch = mkdtempSync(join(tmpdir(), 'nbx-lookup-start-'));
const mappingPath = join(scratch, 'mapping.yaml');
writeFileSync(mappingPath, LOOKUP_MAPPING_TEXT);
afterAll(() => {
  rmSync(webRoot, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
  removeLookupFolders();
});

const ENV = { DATABASE_URL: 'postgres://app_user@db.example.test:5432/neburyx', NEBURYX_CONFIG: mappingPath };
const SENTINEL_KEY = 'LOOKUP_KEY_NEVER_READ_AT_START';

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

const logLineSchema = z.looseObject({ event: z.string().optional(), level: z.number().optional(), destination: z.string().optional() });
const parsedLines = (lines: readonly string[]) => lines.map((line) => logLineSchema.parse(JSON.parse(line)));

describe('the lookup setting', () => {
  it('starts with no destination when it is unset or empty, and the route says nothing is configured', async () => {
    for (const env of [ENV, { ...ENV, NEBURYX_LOOKUP_CONFIG: '' }]) {
      const { io, errors, lines } = run();
      const result = await start(env, io);
      expect(result.exitCode).toBe(0);
      expect(errors).toEqual([]);
      expect(lines.join('')).not.toContain('lookup.configured');
      if ('app' in result) {
        const response = await result.app.inject({ method: 'GET', url: '/v1/lookup/destinations?sourceId=demo' });
        expect(response.statusCode).toBe(200);
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.json()).toEqual({ configured: false, destinations: [] });
        await result.app.close();
      }
    }
  });

  it('refuses a relative path with one line and exit code 1', async () => {
    const { io, errors } = run();
    const result = await start({ ...ENV, NEBURYX_LOOKUP_CONFIG: 'lookup.yaml' }, io);
    expect(result.exitCode).toBe(1);
    expect(errors).toEqual(['invalid configuration: NEBURYX_LOOKUP_CONFIG must be an absolute path\n']);
  });

  it('refuses an invalid file with one line that names the destination and the problem, exit code 1, and writes no started line', async () => {
    const { io, errors, lines } = run();
    const path = makeLookupFile(lookupFileText(destinationOf({ url: 'http://lookup.example.test/x' })));
    const result = await start({ ...ENV, NEBURYX_LOOKUP_CONFIG: path }, io);
    expect(result.exitCode).toBe(1);
    expect(errors).toEqual(['invalid configuration: NEBURYX_LOOKUP_CONFIG destination outside-one has a `url` that is not https\n']);
    expect(lines.join('')).not.toContain('lookup.configured');
  });

  it('starts with a valid file: the route lists only the safe summary, and the log holds the count and IDs and no URL, field or credential', async () => {
    const { io, errors, lines } = run();
    const path = makeLookupFile(lookupFileText(destinationOf({ credentialEnv: SENTINEL_KEY }), destinationOf({ id: 'inside', label: 'Inside', url: 'https://10.1.2.3/secret-path', allowPrivateAddress: true })));
    const result = await start({ ...ENV, NEBURYX_LOOKUP_CONFIG: path }, io);
    expect(result.exitCode).toBe(0);
    expect(errors).toEqual([]);
    const events = parsedLines(lines);
    expect(events.find((line) => line.event === 'lookup.configured')).toMatchObject({ destinations: 2, ids: ['outside-one', 'inside'] });
    expect(events.filter((line) => line.event === 'lookup.private-address-allowed').map((line) => line.destination)).toEqual(['inside']);
    const everything = lines.join('') + errors.join('');
    for (const hidden of [LOOKUP_HOST, '10.1.2.3', 'secret-path', '/v1/check', SENTINEL_KEY, 'subject_name', 'node_a']) expect(everything).not.toContain(hidden);
    if ('app' in result) {
      const response = await result.app.inject({ method: 'GET', url: '/v1/lookup/destinations?sourceId=demo' });
      const body = lookupDestinationsResponseSchema.parse(response.json());
      expect(body.configured).toBe(true);
      expect(body.destinations.map((destination) => [destination.id, destination.host, destination.internalNetwork])).toEqual([['outside-one', LOOKUP_HOST, false], ['inside', '10.1.2.3', true]]);
      for (const hidden of ['secret-path', '/v1/check', SENTINEL_KEY, '"name"', '"code"']) expect(response.body).not.toContain(hidden);
      expect((await result.app.inject({ method: 'GET', url: '/v1/lookup/destinations?sourceId=demo&id=x' })).statusCode).toBe(400);
      await result.app.close();
    }
  });
});
