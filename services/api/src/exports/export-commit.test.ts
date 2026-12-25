import { rmSync } from 'node:fs';
import { exportSchema, TransactionNotCommittedError, type AuditTransaction } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { expireExports, removePurgedFiles } from '../jobs/maintenance.js';
import { createLogger } from '../logger.js';
import { MEMORY_TRANSACTION } from '../testing/memory-transaction.js';
import { removeReleasedFile } from './released-file.js';
import { el, exportWebRoot, startExportRig, type ExportRig } from '../testing/export-rig.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const DAY = 86_400_000;
const body = { kind: 'view', format: 'json', entities: [el('widget', 'W-1')] };
const maintenance = (rig: ExportRig) => ({ store: { ensureAuditPartition: () => Promise.resolve(), purgeExpiredPatterns: () => Promise.resolve(0), purgeExpiredInvestigations: rig.store.purgeExpiredInvestigations }, exports: rig.store, files: rig.files, audit: { record: () => Promise.resolve() }, logger: createLogger({ write: () => undefined }) });
const lost = (): never => {
  throw new Error('the connection was lost');
};

async function create(rig: ExportRig) {
  const investigation = await rig.open();
  return rig.create(investigation.id, body);
}

async function ready(rig: ExportRig) {
  return exportSchema.parse((await create(rig)).json());
}

const disown = (rig: ExportRig): void => {
  const [held] = rig.store.investigations;
  if (held === undefined) throw new Error('the rig holds an investigation');
  rig.store.investigations[0] = { ...held, ownerId: '00000000-0000-4000-8000-0000000000bb' };
};

/** A store whose change does its work and then fails, as a change does whose COMMIT did not answer. */
function failingChange(rig: ExportRig): void {
  Object.assign(rig.store, {
    expireExport: async (_id: string, whileHeld?: () => Promise<void>) => {
      await whileHeld?.();
      return lost();
    },
  });
}

describe('an export whose completion did not answer', () => {
  it('keeps the file and the ready row when the commit took place and its reply was lost', async () => {
    const rig = await startExportRig();
    const real = rig.store.completeExport;
    Object.assign(rig.store, { completeExport: async (...args: Parameters<typeof real>) => (await real(...args), lost()) });
    const response = await create(rig);
    expect(response.json()).toMatchObject({ error: { code: 'EXPORT_FAILED' } });
    expect(rig.store.exports.rows).toMatchObject([{ status: 'ready' }]);
    expect(await rig.files.list()).toHaveLength(1);
    await rig.stop();
  });

  it('keeps the file when the outcome is unknown and nothing was stored, and the expiry task removes it with the stale row', async () => {
    const rig = await startExportRig();
    Object.assign(rig.store, {
      completeExport: async (_id: string, _ready: unknown, beforeCommit?: (transaction: AuditTransaction) => Promise<void>) => {
        await beforeCommit?.(MEMORY_TRANSACTION);
        return lost();
      },
    });
    await create(rig);
    expect(rig.store.exports.rows).toMatchObject([{ status: 'pending' }]);
    expect(await rig.files.list()).toHaveLength(1);
    rig.store.exports.clock.now += 16 * 60_000;
    expect((await expireExports(maintenance(rig))).failed).toBe(1);
    expect(await rig.files.list()).toEqual([]);
    expect(rig.store.exports.cleanup).toEqual([]);
    await rig.stop();
  });

  it('removes the file when the database answered that it rolled back', async () => {
    const rig = await startExportRig();
    Object.assign(rig.store, {
      completeExport: async (_id: string, _ready: unknown, beforeCommit?: (transaction: AuditTransaction) => Promise<void>) => {
        await beforeCommit?.(MEMORY_TRANSACTION);
        throw new TransactionNotCommittedError('ROLLBACK');
      },
    });
    await create(rig);
    expect(rig.store.exports.rows).toMatchObject([{ status: 'failed', storageKey: null }]);
    expect(await rig.files.list()).toEqual([]);
    expect(rig.store.exports.cleanup).toEqual([]);
    await rig.stop();
  });
});

describe('an export whose row cannot take what its file holds', () => {
  it('hands no file out', async () => {
    const rig = await startExportRig();
    const complete = rig.store.completeExport.bind(rig.store);
    const refused: typeof complete = (id, ready, beforeCommit) => (ready.heldReferences.entities.length > 0 ? Promise.reject(new TransactionNotCommittedError('ROLLBACK')) : complete(id, ready, beforeCommit));
    Object.assign(rig.store, { completeExport: refused });
    const response = await create(rig);
    expect(response.json()).toMatchObject({ error: { code: 'EXPORT_FAILED' } });
    expect(rig.store.exports.rows).toMatchObject([{ status: 'failed', heldReferences: null }]);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });
});

describe('an export whose expiry is not committed', () => {
  it('keeps its file when the expiry task cannot commit', async () => {
    const rig = await startExportRig({ retention: { exports_days: 1 } });
    await ready(rig);
    rig.store.exports.clock.now += 2 * DAY;
    failingChange(rig);
    await expect(expireExports(maintenance(rig))).rejects.toThrow('the connection was lost');
    expect(await rig.files.list()).toHaveLength(1);
    await rig.stop();
  });

  it.each([
    ['a download past its expiry', 'expireExport', (rig: ExportRig) => void (rig.store.exports.clock.now += 2 * DAY)],
    ['a refused download', 'expireExport', (rig: ExportRig) => disown(rig)],
    ['a download of a changed file', 'failExport', (rig: ExportRig, id: string) => rig.files.remove(id).then(() => rig.files.write(id, Buffer.from('changed')))],
  ] as const)('keeps the row and its file when %s cannot commit', async (_name, change, arrange) => {
    const rig = await startExportRig({ retention: { exports_days: 1 } });
    const record = await ready(rig);
    await arrange(rig, record.id);
    const attempted: string[] = [];
    Object.assign(rig.store, { [change]: async (id: string) => (attempted.push(id), lost()) });
    expect((await rig.download(record.id)).statusCode).toBe(500);
    expect(attempted).toEqual([record.id]);
    expect(rig.store.exports.rows).toMatchObject([{ status: 'ready', storageKey: record.id }]);
    expect(rig.store.exports.cleanup).toEqual([]);
    expect(await rig.files.list()).toEqual([record.id]);
    await rig.stop();
  });
});

describe('an export that the expiry task took while its file was written', () => {
  it('is not made ready again: the call fails, writes no event and leaves no file', async () => {
    const rig = await startExportRig();
    const real = rig.store.completeExport;
    Object.assign(rig.store, {
      completeExport: async (...args: Parameters<typeof real>) => {
        rig.store.exports.clock.now += 16 * 60_000;
        await expireExports(maintenance(rig));
        return real(...args);
      },
    });
    expect((await create(rig)).json()).toMatchObject({ error: { code: 'EXPORT_FAILED' } });
    expect(rig.store.exports.rows).toMatchObject([{ status: 'failed', storageKey: null }]);
    expect(rig.events.filter((event) => event.action === 'export.create')).toEqual([]);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });
});

describe('a file written after the expiry task had cleared its row', () => {
  it('is queued for the cleanup task when its first removal fails', async () => {
    const rig = await startExportRig();
    const write = rig.files.write;
    const remove = rig.files.remove;
    Object.assign(rig.files, {
      write: async (...args: Parameters<typeof write>) => {
        rig.store.exports.clock.now += 16 * 60_000;
        await expireExports(maintenance(rig));
        const written = await write(...args);
        Object.assign(rig.files, { remove: () => Promise.reject(new Error('locked')) });
        return written;
      },
    });
    expect((await create(rig)).json()).toMatchObject({ error: { code: 'EXPORT_FAILED' } });
    expect(await rig.files.list()).toHaveLength(1);
    expect(rig.store.exports.cleanup).toHaveLength(1);
    Object.assign(rig.files, { remove });
    expect(await removePurgedFiles(maintenance(rig))).toBe(1);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });
});

describe('a file published while the cleanup task is between finding it missing and forgetting it', () => {
  it('is queued again when its writer could not remove it, and the next run removes it', async () => {
    const rig = await startExportRig();
    const key = '33333333-3333-4333-8333-333333333333';
    await rig.store.queueFileCleanup(key);
    const forget = rig.store.forgetFileCleanup;
    const writer = async (): Promise<void> => {
      await rig.files.write(key, Buffer.from('x'));
      await rig.store.queueFileCleanup(key);
      const locked = { ...rig.files, remove: () => Promise.reject(new Error('locked')) };
      await expect(removeReleasedFile(locked, rig.store, key)).rejects.toThrow('locked');
    };
    const exports = { ...rig.store, forgetFileCleanup: async (storageKey: string) => (await writer(), forget(storageKey)) };
    await removePurgedFiles({ ...maintenance(rig), exports });
    expect(rig.store.exports.cleanup).toEqual([key]);
    expect(await removePurgedFiles(maintenance(rig))).toBe(1);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });
});

describe('a file that cannot be removed after its export expired', () => {
  it('waits for the cleanup task, which removes it', async () => {
    const rig = await startExportRig({ retention: { exports_days: 1 } });
    const record = await ready(rig);
    rig.store.exports.clock.now += 2 * DAY;
    const files = { ...rig.files, remove: () => Promise.reject(new Error('locked')) };
    await expect(expireExports({ ...maintenance(rig), files })).rejects.toThrow('locked');
    expect(rig.store.exports.rows).toMatchObject([{ status: 'expired', storageKey: null }]);
    expect(rig.store.exports.cleanup).toEqual([record.id]);
    expect(await removePurgedFiles(maintenance(rig))).toBe(1);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });
});
