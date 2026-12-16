import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { stringify } from 'yaml';
import { afterAll, describe, expect, it } from 'vitest';
import { assembleGate } from '../gate/assemble.js';
import type { SourceGate, SourceGateOptions } from '../gate/source-gate.js';
import { mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { start, type StartIo } from '../start.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeExportDirectory } from '../testing/export-directory.js';
import { createMemoryAuditStore } from '../testing/memory-audit-store.js';
import { makeWebRoot } from '../testing/web-root.js';
import { StoreProbeError, type AuditStore } from './store-sink.js';

const webRoot = makeWebRoot();
const exportDirectory = makeExportDirectory();
const folder = mkdtempSync(join(tmpdir(), 'audit-probe-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
const plainFile = join(folder, 'plain.yaml');
writeFileSync(plainFile, stringify({ sources: [] }));
const DATABASE_URL = 'postgres://app_user@db.example.test:5432/neburyx';

function rig(auditStore: AuditStore) {
  const errors: string[] = [];
  const closed: string[] = [];
  const io: StartIo = {
    stderr: { write: (text) => errors.push(text) },
    logger: pino({ level: 'silent' }),
    defaultWebRoot: webRoot,
    defaultExportDirectory: exportDirectory,
    openStore: () => {
      const store = memoryAppStore();
      return { ...store, close: () => (closed.push('store'), store.close()) };
    },
    openAuditStore: () => ({ ...auditStore, close: () => (closed.push('audit store'), auditStore.close()) }),
    tasks: [],
    portOverride: 0,
  };
  return { io, errors, closed };
}

describe('the start-up proof of the audit store', () => {
  it('starts when the store takes a write', async () => {
    const { io, errors } = rig(createMemoryAuditStore());
    const result = await start({ DATABASE_URL, NEBURYX_CONFIG: plainFile }, io);
    expect(result.exitCode).toBe(0);
    expect(errors.join('')).toBe('');
    if (result.exitCode === 0) await result.app.close();
  });

  it.each(['missing-table', 'no-execute-right', 'missing-function', 'unreachable', 'timeout'] as const)('refuses to start, names the cause %s and listens on nothing, when the store cannot take a write', async (cause) => {
    const failing: AuditStore = { ...createMemoryAuditStore(), probe: () => Promise.reject(new StoreProbeError(cause)) };
    const { io, errors, closed } = rig(failing);
    const result = await start({ DATABASE_URL, NEBURYX_CONFIG: plainFile }, io);
    expect(result).toEqual({ exitCode: 1 });
    const text = errors.join('');
    expect(text).toContain(`the audit store cannot take a write (${cause})`);
    expect(text).toContain('audit_events');
    expect(text).not.toContain(DATABASE_URL);
    expect(closed).toEqual(expect.arrayContaining(['audit store', 'store']));
  });

  it('refuses an audit setting that leaves out the built-in store, before it opens anything', async () => {
    const { io, errors, closed } = rig(createMemoryAuditStore());
    const result = await start({ DATABASE_URL, NEBURYX_CONFIG: plainFile, NEBURYX_AUDIT_SINKS: 'stdout' }, io);
    expect(result).toEqual({ exitCode: 1 });
    expect(errors.join('')).toContain('NEBURYX_AUDIT_SINKS');
    expect(closed).toEqual([]);
  });

  it('stops the start, naming the audit store, when a check of a source cannot have its event stored after the probe passed', async () => {
    const store = createMemoryAuditStore();
    store.failWrites = true;
    const { io, errors } = rig(store);
    const executor = new TestExecutor(() => Promise.resolve({ status: 'rows', rows: [{ name: 'Neo4j Kernel', version: '5.26.0', edition: 'community' }] }));
    const openSourceGate = (options: SourceGateOptions): SourceGate => {
      const parts = assembleGate({ mapping: mappingOf(sourceWith('alpha')), seams: options.seams, executor, logger: { warn: () => undefined } });
      return { ...parts, close: () => Promise.resolve() };
    };
    const config = join(folder, 'one-source.yaml');
    writeFileSync(config, fileOf(baseSource({ id: 'alpha' })));
    const result = await start({ DATABASE_URL, NEBURYX_CONFIG: config }, { ...io, openSourceGate });
    expect(result).toEqual({ exitCode: 1 });
    expect(errors.join('')).toMatch(/audit store|start-up checks/);
  });
});
