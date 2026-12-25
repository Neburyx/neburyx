import { mkdirSync, rmSync } from 'node:fs';
import { lstat, mkdir, readFile, symlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { expireExports, type MaintenanceDeps } from '../jobs/maintenance.js';
import { createLogger } from '../logger.js';
import { makeExportDirectory } from '../testing/export-directory.js';
import { memoryExports } from '../testing/memory-exports.js';
import { createExportFileStore } from './store.js';

const HOUR = 3_600_000;
const id = (digit: number): string => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`;
const directories: string[] = [];

afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function folder() {
  const directory = makeExportDirectory();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  directories.push(dirname(directory));
  const exports = memoryExports({ investigations: [], isDeleted: () => false });
  const files = createExportFileStore(directory);
  const deps: MaintenanceDeps = { store: { ensureAuditPartition: () => Promise.resolve(), purgeExpiredInvestigations: () => Promise.resolve(0), purgeExpiredPatterns: () => Promise.resolve(0) }, exports, files, audit: { record: () => Promise.resolve() }, logger: createLogger({ write: () => undefined }) };
  return { directory, exports, files, deps };
}

async function aged(path: string, hours: number): Promise<void> {
  const then = new Date(Date.now() - hours * HOUR);
  await utimes(path, then, then);
}

async function file(directory: string, name: string, hours: number): Promise<string> {
  const path = join(directory, name);
  await writeFile(path, 'x');
  await aged(path, hours);
  return path;
}

const there = async (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);

async function row(exports: ReturnType<typeof folder>['exports'], rowId: string, status: 'pending' | 'ready' | 'failed'): Promise<void> {
  await exports.insertExport({ id: rowId, investigationId: 'i', requestedBy: 'u', policyVersion: 'none', sourceIdentityHash: 'x', kind: 'view', format: 'json', retentionDays: 7 });
  if (status === 'ready') await exports.completeExport(rowId, { filename: 'x.json', storageKey: rowId, sizeBytes: 1, sha256: 'a', masked: false, maskedFieldCount: 0, heldReferences: { entities: [], relationships: [] } });
  if (status === 'failed') await exports.failExport(rowId, 'EXPORT_FAILED', 'pending');
  // the cleanup task has already forgotten it, as in the cases that leave a file behind
  await exports.forgetFileCleanup(rowId);
}

describe('the files of the export folder that no export keeps', () => {
  it('go once they are a day old, whether their row is failed or gone, and are counted', async () => {
    const { directory, exports, deps } = folder();
    await row(exports, id(1), 'failed');
    const failed = await file(directory, id(1), 25);
    const gone = await file(directory, id(2), 25);
    expect(await expireExports(deps)).toMatchObject({ orphanedFiles: 2 });
    expect([await there(failed), await there(gone)]).toEqual([false, false]);
  });

  it('stay while they are younger than a day', async () => {
    const { directory, deps } = folder();
    const young = await file(directory, id(1), 23);
    expect(await expireExports(deps)).toMatchObject({ orphanedFiles: 0 });
    expect(await there(young)).toBe(true);
  });

  it.each(['ready', 'pending'] as const)('are not the files of a %s row, however old', async (status) => {
    const { directory, exports, deps } = folder();
    await row(exports, id(1), status);
    const kept = await file(directory, id(1), 1000);
    expect(await expireExports(deps)).toMatchObject({ orphanedFiles: 0 });
    expect(await there(kept)).toBe(true);
  });

  it('are left to the cleanup task while it has a record of them', async () => {
    const { directory, exports, deps } = folder();
    await exports.queueFileCleanup(id(1));
    const queued = await file(directory, id(1), 25);
    expect(await expireExports(deps)).toMatchObject({ orphanedFiles: 0 });
    expect(await there(queued)).toBe(true);
  });

  it('are only regular files in the folder that are named as an export is: links, folders, other names and what a link points to stay', async () => {
    const { directory, deps } = folder();
    const outside = await file(dirname(directory), id(9), 1000);
    const link = join(directory, id(1));
    await symlink(outside, link);
    const nested = join(directory, id(2));
    await mkdir(nested);
    await aged(nested, 1000);
    const other = await file(directory, 'notes.txt', 1000);
    expect(await expireExports(deps)).toMatchObject({ orphanedFiles: 0 });
    expect([await there(link), await there(nested), await there(other), await there(outside)]).toEqual([true, true, true, true]);
    expect(await readFile(outside, 'utf8')).toBe('x');
  });

  it('fail the run when one cannot be removed, after the others are gone', async () => {
    const { directory, files, deps } = folder();
    const stuck = await file(directory, id(1), 25);
    const other = await file(directory, id(2), 25);
    const remove = (key: string): Promise<void> => (key === id(1) ? Promise.reject(new Error('locked')) : files.remove(key));
    await expect(expireExports({ ...deps, files: { ...files, remove } })).rejects.toThrow('locked');
    expect([await there(stuck), await there(other)]).toEqual([true, false]);
  });
});
