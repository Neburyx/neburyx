import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { PurgeRefusedError, purgeExpiredPacks, warnIfLoginCannotPurge, type PurgeClient, type PurgePool } from './purge.js';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const DAY_MS = 86_400_000;

interface Row extends Record<string, unknown> {
  pack_id: string;
  source_id: string;
  investigation_id: string;
  storage_key: string;
  size_bytes: number;
  created_at: Date;
}

const dir = async (): Promise<string> => mkdtemp(join(tmpdir(), 'nbx-purge-'));
const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

async function rig(options: { rows: Row[]; claimError?: { code: string; message?: string }; auditError?: Error; purgeRows?: number; commitError?: Error; commitTag?: string; rollbackError?: Error; files?: Record<string, string> }) {
  const directory = await dir();
  folders.push(directory);
  await mkdir(directory, { recursive: true });
  for (const [name, content] of Object.entries(options.files ?? {})) await writeFile(join(directory, name), content);
  const calls: string[] = [];
  const events: AuditEvent[] = [];
  const transactions: unknown[] = [];
  const released: unknown[] = [];
  const client: PurgeClient = {
    query: (text, values) => {
      calls.push(text.split('(')[0]?.trim() ?? text);
      if (text.startsWith('SELECT * FROM public.evidence_packs_claim')) {
        if (options.claimError !== undefined) return Promise.reject(Object.assign(new Error(options.claimError.message ?? 'refused'), options.claimError));
        return Promise.resolve({ rows: options.rows.filter((row) => row.pack_id === values?.[0]) });
      }
      if (text.startsWith('SELECT * FROM public.evidence_packs_purge')) return Promise.resolve({ rows: Array.from({ length: options.purgeRows ?? 1 }, () => ({})) });
      if (text === 'COMMIT') return options.commitError === undefined ? Promise.resolve({ rows: [], command: options.commitTag ?? 'COMMIT' }) : Promise.reject(options.commitError);
      if (text === 'ROLLBACK' && options.rollbackError !== undefined) return Promise.reject(options.rollbackError);
      return Promise.resolve({ rows: [] });
    },
    release: (error) => {
      released.push(error);
      calls.push('release');
    },
  };
  const audit: AuditSink = {
    record: (event, writeOptions) => {
      calls.push('audit');
      events.push(event);
      transactions.push(writeOptions?.transaction);
      return options.auditError === undefined ? Promise.resolve() : Promise.reject(options.auditError);
    },
  };
  const candidates: unknown[][] = [];
  const pool: PurgePool = {
    query: (_text, values) => {
      candidates.push([...(values ?? [])]);
      return Promise.resolve({ rows: candidates.length === 1 ? options.rows : [] });
    },
    connect: () => Promise.resolve(client),
  };
  const logs: string[] = [];
  const logger = { warn: (fields: Readonly<Record<string, unknown>>) => logs.push(String(fields['event'])), info: (fields: Readonly<Record<string, unknown>>) => logs.push(String(fields['event'])) };
  return { directory, calls, events, transactions, released, candidates, logs, deps: { pool, audit, directory, logger, now: () => NOW }, client };
}

const INVESTIGATION = '6f1c2a4e-9b3d-4c5e-8f70-1a2b3c4d5e6f';
const row = (packId: string, overrides: Partial<Row> = {}): Row => ({ pack_id: packId, source_id: 'alpha', investigation_id: INVESTIGATION, storage_key: `${packId}.zip`, size_bytes: 4, created_at: new Date('2026-01-01T00:00:00Z'), ...overrides });
const exists = async (directory: string, name: string): Promise<boolean> => readFile(join(directory, name)).then(() => true, () => false);

describe('purgeExpiredPacks', () => {
  it('touches nothing when no period is set', async () => {
    const held = await rig({ rows: [row('pack-1')], files: { 'pack-1.zip': 'abcd' } });
    expect(await purgeExpiredPacks(held.deps, undefined)).toEqual({ purged: 0, unmatched: 0 });
    expect(held.calls).toEqual([]);
    expect(held.candidates).toEqual([]);
    expect(await exists(held.directory, 'pack-1.zip')).toBe(true);
  });

  it('leaves the pack and fails the run when the audit write rejects, and touches no later pack', async () => {
    const held = await rig({ rows: [row('pack-1'), row('pack-2')], auditError: new Error('down'), files: { 'pack-1.zip': 'abcd', 'pack-2.zip': 'abcd' } });
    await expect(purgeExpiredPacks(held.deps, 30)).rejects.toThrow('down');
    expect(held.calls.filter((call) => call.includes('evidence_packs_purge'))).toEqual([]);
    expect(held.calls).toContain('ROLLBACK');
    expect(held.calls.filter((call) => call === 'audit')).toHaveLength(1);
    expect(await exists(held.directory, 'pack-1.zip')).toBe(true);
    expect(await exists(held.directory, 'pack-2.zip')).toBe(true);
  });

  it('refuses before any audit call when the database refuses the login, with a message that names no pack', async () => {
    const held = await rig({ rows: [row('pack-1')], claimError: { code: '42501', message: 'the retention purge cannot run for a login that owns the evidence table or belongs to its owner role' }, files: { 'pack-1.zip': 'abcd' } });
    const failure = await purgeExpiredPacks(held.deps, 30).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PurgeRefusedError);
    expect(String((failure as Error).message)).not.toContain('pack-1');
    expect(held.events).toEqual([]);
    expect(await exists(held.directory, 'pack-1.zip')).toBe(true);
  });

  it('reports a missing EXECUTE grant as it is, not as an owner login', async () => {
    const held = await rig({ rows: [row('pack-1')], claimError: { code: '42501', message: 'permission denied for function evidence_packs_claim' }, files: { 'pack-1.zip': 'abcd' } });
    const failure = await purgeExpiredPacks(held.deps, 30).catch((error: unknown) => error);
    expect(failure).not.toBeInstanceOf(PurgeRefusedError);
    expect(String((failure as Error).message)).toContain('permission denied');
  });

  it('keeps the file when the purge function removes no row', async () => {
    const held = await rig({ rows: [row('pack-1')], purgeRows: 0, files: { 'pack-1.zip': 'abcd' } });
    await expect(purgeExpiredPacks(held.deps, 30)).rejects.toThrow('not removed');
    expect(held.calls).not.toContain('COMMIT');
    expect(held.calls).toContain('ROLLBACK');
    expect(await exists(held.directory, 'pack-1.zip')).toBe(true);
  });

  it('keeps the file when the commit is not confirmed', async () => {
    const held = await rig({ rows: [row('pack-1')], commitError: new Error('connection lost'), files: { 'pack-1.zip': 'abcd' } });
    await expect(purgeExpiredPacks(held.deps, 30)).rejects.toThrow('connection lost');
    expect(await exists(held.directory, 'pack-1.zip')).toBe(true);
  });

  it('keeps the file when the commit resolves with the ROLLBACK tag', async () => {
    const held = await rig({ rows: [row('pack-1')], commitTag: 'ROLLBACK', files: { 'pack-1.zip': 'abcd' } });
    await expect(purgeExpiredPacks(held.deps, 30)).rejects.toThrow('not committed');
    expect(await exists(held.directory, 'pack-1.zip')).toBe(true);
  });

  it('discards the connection when the rollback fails', async () => {
    const held = await rig({ rows: [row('pack-1')], auditError: new Error('down'), rollbackError: new Error('gone'), files: { 'pack-1.zip': 'abcd' } });
    await expect(purgeExpiredPacks(held.deps, 30)).rejects.toThrow('down');
    expect(held.released[0]).toBeInstanceOf(Error);
  });

  it('leaves a symlink at the canonical name, whatever its target, with no event', async () => {
    const held = await rig({ rows: [row('pack-1')], files: { 'target.bin': 'abcd' } });
    await symlink(join(held.directory, 'target.bin'), join(held.directory, 'pack-1.zip'));
    expect(await purgeExpiredPacks(held.deps, 30)).toEqual({ purged: 0, unmatched: 1 });
    expect(held.events).toEqual([]);
    expect(await exists(held.directory, 'target.bin')).toBe(true);
  });

  it.each([
    ['a storage key that is another pack file name', row('pack-1', { storage_key: 'pack-2.zip' })],
    ['a missing file', row('pack-9')],
    ['a file of another size', row('pack-1', { size_bytes: 5 })],
    ['an unsafe pack id whose derived key matches', row('../escape', { storage_key: '../escape.zip' })],
  ])('leaves a record with %s, writes no event and counts it', async (_name, candidate) => {
    const held = await rig({ rows: [candidate], files: { 'pack-1.zip': 'abcd', 'pack-2.zip': 'abcd' } });
    expect(await purgeExpiredPacks(held.deps, 30)).toEqual({ purged: 0, unmatched: 1 });
    expect(held.events).toEqual([]);
    expect(held.calls.filter((call) => call.includes('evidence_packs_purge'))).toEqual([]);
    expect(await exists(held.directory, 'pack-1.zip')).toBe(true);
    expect(held.logs).toContain('evidence_pack.purge_unmatched');
  });

  it('removes a pack whose investigation is no UUID, with an event that names none', async () => {
    const held = await rig({ rows: [row('pack-1', { investigation_id: 'inv-1' })], files: { 'pack-1.zip': 'abcd' } });
    expect(await purgeExpiredPacks(held.deps, 30)).toEqual({ purged: 1, unmatched: 0 });
    expect(held.events).toHaveLength(1);
    expect(held.events[0]).not.toHaveProperty('investigationId');
  });

  it('writes the event through the transaction, deletes, commits, then removes the file, with the cutoff of the run', async () => {
    const held = await rig({ rows: [row('pack-1')], files: { 'pack-1.zip': 'abcd' } });
    expect(await purgeExpiredPacks(held.deps, 30)).toEqual({ purged: 1, unmatched: 0 });
    expect(held.events).toEqual([{ actorId: 'system', actorRole: 'system', action: 'evidence.pack.purge', traceId: 'purge', result: 'success', sourceId: 'alpha', investigationId: INVESTIGATION, resourceType: 'evidence_pack', resourceRef: 'pack-1' }]);
    expect(held.transactions).toEqual([held.client]);
    expect(held.calls.filter((call) => call !== 'release')).toEqual(['BEGIN', 'SELECT * FROM public.evidence_packs_claim', 'audit', 'SELECT * FROM public.evidence_packs_purge', 'COMMIT']);
    expect(held.candidates[0]?.[0]).toEqual(new Date(NOW.getTime() - 30 * DAY_MS));
    expect(await exists(held.directory, 'pack-1.zip')).toBe(false);
  });

  it('skips a pack another purge holds or that is no longer expired, without an event', async () => {
    const held = await rig({ rows: [], files: {} });
    held.candidates.length = 0;
    const pool: PurgePool = { query: () => Promise.resolve({ rows: [row('pack-1')] }), connect: held.deps.pool.connect };
    expect(await purgeExpiredPacks({ ...held.deps, pool }, 30)).toEqual({ purged: 0, unmatched: 0 });
    expect(held.events).toEqual([]);
  });

  it('counts a file that is already gone as removed after the commit', async () => {
    const held = await rig({ rows: [row('pack-1')], files: { 'pack-1.zip': 'abcd' } });
    const original = held.client.query;
    held.client.query = async (text, values) => {
      const result = await original(text, values);
      if (text === 'COMMIT') await rm(join(held.directory, 'pack-1.zip'));
      return result;
    };
    expect(await purgeExpiredPacks(held.deps, 30)).toEqual({ purged: 1, unmatched: 0 });
  });

  it('does not let unmatched records hold back later eligible packs across a batch boundary', async () => {
    const many = Array.from({ length: 101 }, (_, index) => row(`pack-${String(index).padStart(3, '0')}`, { storage_key: index < 100 ? 'other.zip' : `pack-${String(index).padStart(3, '0')}.zip`, created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)) }));
    const held = await rig({ rows: many, files: { 'pack-100.zip': 'abcd' } });
    const pages: unknown[][] = [];
    const pool: PurgePool = {
      query: (_text, values) => {
        pages.push([...(values ?? [])]);
        const after = values?.length === 3 ? { at: new Date(String(values[1])).getTime(), id: String(values[2]) } : undefined;
        const next = many.filter((candidate) => after === undefined || candidate.created_at.getTime() > after.at || (candidate.created_at.getTime() === after.at && candidate.pack_id > after.id));
        return Promise.resolve({ rows: next.slice(0, 100).map((candidate) => ({ ...candidate, created_text: candidate.created_at.toISOString() })) });
      },
      connect: held.deps.pool.connect,
    };
    expect(await purgeExpiredPacks({ ...held.deps, pool }, 30)).toEqual({ purged: 1, unmatched: 100 });
    expect(pages).toHaveLength(2);
    expect(held.events.map((event) => event.resourceRef)).toEqual(['pack-100']);
  });

  it('fails with a message that names neither the pack nor a path when the file cannot be removed after the commit', async () => {
    const held = await rig({ rows: [row('pack-1')], files: { 'pack-1.zip': 'abcd' } });
    await chmod(held.directory, 0o500);
    try {
      const failure = await purgeExpiredPacks(held.deps, 30).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(String((failure as Error).message)).not.toMatch(/pack-1|nbx-purge/);
    } finally {
      await chmod(held.directory, 0o700);
    }
    expect(held.calls).toContain('COMMIT');
    expect(held.events).toHaveLength(1);
  });
});

describe('warnIfLoginCannotPurge', () => {
  const poolAnswering = (rows: Record<string, unknown>[] | Error): Pick<PurgePool, 'query'> => ({ query: () => (rows instanceof Error ? Promise.reject(rows) : Promise.resolve({ rows })) });

  it('warns once when the login owns the table or belongs to its owner role, and says nothing otherwise or when the database cannot answer', async () => {
    const warnings: string[] = [];
    const logger = { warn: (fields: Readonly<Record<string, unknown>>) => warnings.push(String(fields['event'])) };
    await warnIfLoginCannotPurge(poolAnswering([{ blocked: true }]), logger);
    expect(warnings).toEqual(['evidence_pack.purge_unavailable']);
    await warnIfLoginCannotPurge(poolAnswering([{ blocked: false }]), logger);
    await warnIfLoginCannotPurge(poolAnswering([]), logger);
    await warnIfLoginCannotPurge(poolAnswering(new Error('down')), logger);
    expect(warnings).toHaveLength(1);
  });
});
