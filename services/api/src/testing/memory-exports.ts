import type { DeniedEvent } from '../seams/refusal-note.js';
import type { ExportRow, ExportStore, ExportWithInvestigation, IdempotencyStart } from '../db/exports-repository.js';
import type { InvestigationRow } from '../db/investigations-repository.js';
import { MEMORY_TRANSACTION } from './memory-transaction.js';

const DAY_MS = 86_400_000;
const IDEMPOTENCY_MS = DAY_MS;
const ABANDONED_MS = 15 * 60_000;

interface KeyEntry {
  readonly userId: string;
  readonly key: string;
  readonly fingerprint: string;
  readonly policyVersion: string;
  readonly createdAt: number;
  readonly claim: string;
  state: 'running' | 'done';
  statusCode?: number;
  denied?: DeniedEvent;
  response?: unknown;
}

export interface MemoryExports extends ExportStore {
  readonly rows: ExportRow[];
  readonly keys: KeyEntry[];
  /** The file keys left to remove. */
  readonly cleanup: string[];
  /** The clock of the store, in milliseconds: it moves with the clock the store was given, and a test moves it further by setting it. */
  readonly clock: { now: number };
}

export function memoryExports(deps: { readonly investigations: readonly InvestigationRow[]; readonly isDeleted: (id: string) => boolean; readonly now?: () => number }): MemoryExports {
  const rows: ExportRow[] = [];
  const keys: KeyEntry[] = [];
  const cleanup: string[] = [];
  let claims = 0;
  const started = Date.now();
  const base = (): number => deps.now?.() ?? started;
  let moved = 0;
  const clock = {
    get now(): number {
      return base() + moved;
    },
    set now(value: number) {
      moved = value - base();
    },
  };
  const replace = (id: string, change: Partial<ExportRow>): void => {
    const index = rows.findIndex((row) => row.id === id);
    const held = rows[index];
    if (held !== undefined) rows[index] = { ...held, ...change };
  };
  const release = (id: string, states: readonly ExportRow['status'][], change: Partial<ExportRow>): boolean => {
    const held = rows.find((row) => row.id === id);
    if (held === undefined || !states.includes(held.status)) return false;
    replace(id, { ...change, storageKey: null });
    if (!cleanup.includes(id)) cleanup.push(id);
    return true;
  };
  const live = (entry: KeyEntry): boolean => clock.now - entry.createdAt < IDEMPOTENCY_MS;
  return {
    rows,
    keys,
    cleanup,
    clock,
    insertExport: (input) => {
      const row: ExportRow = {
        id: input.id,
        investigationId: input.investigationId,
        requestedBy: input.requestedBy,
        policyVersion: input.policyVersion,
        sourceIdentityHash: input.sourceIdentityHash,
        kind: input.kind,
        format: input.format,
        masked: false,
        maskedFieldCount: 0,
        status: 'pending',
        filename: null,
        storageKey: null,
        sizeBytes: null,
        sha256: null,
        errorCode: null,
        heldReferences: null,
        createdAt: new Date(clock.now).toISOString(),
        expiresAt: new Date(clock.now + input.retentionDays * DAY_MS).toISOString(),
      };
      rows.push(row);
      return Promise.resolve(row);
    },
    completeExport: async (id, ready, beforeCommit) => {
      if (rows.find((row) => row.id === id)?.status !== 'pending') throw new Error('the export is no longer pending');
      await beforeCommit?.(MEMORY_TRANSACTION);
      replace(id, { status: 'ready', ...ready, errorCode: null });
    },
    failExport: (id, errorCode, from) => Promise.resolve(release(id, [from], { status: 'failed', errorCode })),
    readExport: (id, requestedBy) => {
      const row = rows.find((candidate) => candidate.id === id && candidate.requestedBy === requestedBy);
      if (row === undefined) return Promise.resolve(undefined);
      const investigation = deps.investigations.find((candidate) => candidate.id === row.investigationId);
      const answer: ExportWithInvestigation = {
        row,
        expiredNow: Date.parse(row.expiresAt) <= clock.now,
        investigation: investigation === undefined ? undefined : { ownerId: investigation.ownerId, sourceId: investigation.sourceId, deleted: deps.isDeleted(investigation.id) },
      };
      return Promise.resolve(answer);
    },
    expireExport: (id) => Promise.resolve(release(id, ['ready', 'pending'], { status: 'expired' })),
    deleteOldAuditExports: () => {
      const old = rows.filter((row) => row.kind === 'audit-csv' && (row.status === 'expired' || row.status === 'failed') && Date.parse(row.expiresAt) <= clock.now - 30 * DAY_MS);
      for (const row of old) rows.splice(rows.indexOf(row), 1);
      return Promise.resolve(old.length);
    },
    listExpiredExports: () => Promise.resolve(rows.filter((row) => row.status === 'ready' && Date.parse(row.expiresAt) <= clock.now).map((row) => ({ id: row.id, storageKey: row.storageKey }))),
    listStalePendingExports: (olderThanMs) => Promise.resolve(rows.filter((row) => row.status === 'pending' && Date.parse(row.createdAt) <= clock.now - olderThanMs).map((row) => row.id)),
    exportFilesKept: (names) => Promise.resolve(names.filter((name) => rows.some((row) => (row.status === 'ready' && row.storageKey === name) || (row.status === 'pending' && row.id === name)))),
    recordFileCleanup: (investigationId) => {
      for (const row of rows) if (row.investigationId === investigationId && !cleanup.includes(row.id)) cleanup.push(row.id);
      return Promise.resolve();
    },
    queueFileCleanup: (storageKey) => {
      if (!cleanup.includes(storageKey)) cleanup.push(storageKey);
      return Promise.resolve();
    },
    fileCleanupKeys: (after, limit) =>
      Promise.resolve(
        [...cleanup]
          .sort()
          .filter((key) => after === undefined || key > after)
          .slice(0, limit),
      ),
    fileCleanupAmong: (keys) => Promise.resolve(keys.filter((key) => cleanup.includes(key))),
    forgetFileCleanup: (storageKey) => {
      const at = cleanup.indexOf(storageKey);
      if (at >= 0) cleanup.splice(at, 1);
      return Promise.resolve();
    },
    startIdempotent: (call) => {
      const index = keys.findIndex((entry) => entry.userId === call.userId && entry.key === call.key);
      const held = keys[index];
      if (held !== undefined && !live(held)) keys.splice(index, 1);
      const abandoned = held?.state === 'running' && clock.now - held.createdAt >= ABANDONED_MS;
      if (abandoned && held !== undefined) keys.splice(keys.indexOf(held), 1);
      const current = held !== undefined && live(held) && !abandoned ? held : undefined;
      if (current === undefined) {
        keys.push({ userId: call.userId, key: call.key, fingerprint: call.fingerprint, policyVersion: call.policyVersion, createdAt: clock.now, claim: String((claims += 1)), state: 'running' });
        return Promise.resolve<IdempotencyStart>({ outcome: 'new', claim: String(claims) });
      }
      if (current.fingerprint !== call.fingerprint || current.state === 'running' || current.statusCode === undefined) return Promise.resolve<IdempotencyStart>({ outcome: 'conflict' });
      return Promise.resolve<IdempotencyStart>({ outcome: 'replay', statusCode: current.statusCode, response: current.response, policyVersion: current.policyVersion, ...(current.denied === undefined ? {} : { denied: current.denied }) });
    },
    finishIdempotent: async (userId, key, claim, statusCode, response, denied, beforeWrite) => {
      await beforeWrite?.();
      const held = keys.find((entry) => entry.userId === userId && entry.key === key && entry.claim === claim);
      if (held !== undefined) {
        held.state = 'done';
        held.statusCode = statusCode;
        held.response = response;
        if (denied === undefined) delete held.denied;
        else held.denied = denied;
      }
    },
    forgetIdempotent: (userId, key, claim) => {
      const index = keys.findIndex((entry) => entry.userId === userId && entry.key === key && entry.claim === claim);
      if (index >= 0) keys.splice(index, 1);
      return Promise.resolve();
    },
    deleteStaleIdempotent: () => {
      const before = keys.length;
      const kept = keys.filter(live);
      keys.splice(0, keys.length, ...kept);
      return Promise.resolve(before - kept.length);
    },
  };
}
