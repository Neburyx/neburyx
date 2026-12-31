import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { TransactionNotCommittedError } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterEach, describe, expect, it } from 'vitest';
import type { StoredAuditView } from '../db/audit-view-repository.js';
import { createExportFileStore } from '../exports/store.js';
import type { AuditEvent, Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { makeExportDirectory } from '../testing/export-directory.js';
import { DECLARED, hiddenMapping, ruleDigestForTest } from '../testing/hidden-types-fixtures.js';
import { memoryExports } from '../testing/memory-exports.js';
import { createAuditExport } from './admin-export.js';

const ADMIN: Principal = { ...LOCAL_IDENTITY.principal, id: '0192f000-0000-7000-8000-000000000001', displayName: 'Avery Admin', role: 'administrator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
const CASE = '0192f000-0000-7000-8000-000000000101';
const mapping = hiddenMapping({ uri: 'neo4j+s://graph.example.test:7687' }, { mode: 'user_based' });
const TODAY = '2026-03-02';

const stored = (extra: Partial<StoredAuditView> = {}): StoredAuditView => ({
  id: '0192f000-0000-7000-8000-000000000501', at: '2026-03-02T05:33:22.123456Z', actorId: ADMIN.id, actorName: 'Avery Admin', actorRole: 'administrator', action: 'graph.expand', result: 'success', sourceId: 'demo',
  resourceType: null, resourceRef: null, resourceName: null, caseRef: 'CASE-1', detail: null, resourceIsLive: false, investigations: [{ id: CASE, sourceId: 'demo' }], ...extra,
});

const made: string[] = [];
afterEach(() => {
  for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Options {
  readonly rows?: readonly StoredAuditView[];
  readonly audit?: 'refuses' | 'refuses replays';
  /** Runs once the event of the export is written, before the commit. */
  readonly afterEvent?: (state: { live: { id: string; sourceId: string }[]; hidden: string[] }) => void;
  readonly commit?: 'rolled back';
}

function rig(options: Options = {}) {
  const directory = makeExportDirectory();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  made.push(directory);
  const exports = memoryExports({ investigations: [], isDeleted: () => false });
  const events: AuditEvent[] = [];
  const state = { live: [{ id: CASE, sourceId: 'demo' }], hidden: [] as string[] };
  const roles = createRolePolicy();
  const create = createAuditExport({
    store: {
      ...exports,
      completeExport: async (id, ready, beforeCommit) => {
        if (options.commit !== 'rolled back') return exports.completeExport(id, ready, beforeCommit);
        await beforeCommit?.({ query: () => Promise.resolve({ rows: [] }) } as never);
        throw new TransactionNotCommittedError('ROLLBACK');
      },
      listTrailEvents: (query) => Promise.resolve((options.rows ?? [stored()]).slice(0, query.limit)),
      listTrailChoices: () => Promise.resolve({ actors: [], actions: [] }),
      liveInvestigations: () => Promise.resolve(state.live),
    },
    files: createExportFileStore(directory),
    mapping,
    declaredTypesOf: (id) => ({ ...DECLARED(id), ruleDigestOf: ruleDigestForTest, confirmRules: () => Promise.resolve() }),
    policy: {
      ...roles,
      decideSource: async (request) => {
        const answer = await roles.decideSource?.(request);
        if (answer === undefined) throw new Error('expected a decision');
        return answer.allowed ? { ...answer, restrictedEntityTypes: [...state.hidden] } : answer;
      },
    },
    delivery: { record: async (event) => {
      if (options.audit === 'refuses replays') throw new Error('not stored');
      events.push(event);
    } },
    refusals: { record: async (event) => { events.push(event); } },
    audit: { record: async (event) => {
      if (options.audit === 'refuses') throw new Error('not stored');
      events.push(event);
      options.afterEvent?.(state);
    } },
    logger: { warn: () => undefined },
    clock: () => Date.parse(`${TODAY}T10:00:00Z`),
    retentionDays: 7,
  });
  let keys = 0;
  const call = (key: string, request: object = {}, confirm: () => Promise<void> = () => Promise.resolve(), principal: Principal = ADMIN) => create({ principal, traceId: 'trace', confirm, key, fingerprint: JSON.stringify(request), request: { from: TODAY, to: TODAY, ...request } });
  const run = async (request: object = {}, confirm?: () => Promise<void>) => (await call(`audit-export-key-${(keys += 1)}`, request, confirm)).record;
  const fileText = async (): Promise<string> => {
    const [row] = exports.rows;
    const bytes = await createExportFileStore(directory).read(row?.storageKey ?? '');
    return bytes?.toString('utf8') ?? '';
  };
  return { run, call, state, exports, events, directory, fileText };
}

const quoted = (...cells: string[]): string => cells.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(',');
const NOTES = [quoted('# Audit exports contain event metadata only.'), quoted('# Where a source has something hidden from you, some refused and denied requests are not listed.')];
const COLUMNS = quoted('Timestamp (UTC)', 'User', 'Role', 'Action', 'Action code', 'Investigation', 'Source', 'Resource type', 'Resource', 'Status');

describe('the CSV file of the audit log', () => {
  it('starts with its header lines and columns, also with no events', async () => {
    const { run, fileText, events } = rig({ rows: [] });
    const record = await run();
    expect(record).toMatchObject({ status: 'ready', format: 'csv', filename: 'neburyx-audit-20260302T100000Z.csv' });
    expect((await fileText()).split('\r\n')).toEqual([
      `\uFEFF${quoted('# audit log export')}`, quoted('# exported by: Avery Admin'), quoted('# exported time: 2026-03-02T10:00:00.000Z'), quoted('# range (UTC): 2026-03-02 to 2026-03-02'), quoted('# user: all'), quoted('# action: all'), quoted('# status: all'), quoted('# events: 0'), ...NOTES,
      COLUMNS, '',
    ]);
    expect(events).toMatchObject([{ action: 'audit.export.create', result: 'success', detail: { export: { format: 'csv', kind: 'audit-csv', from: TODAY, to: TODAY, rows: 0 } } }]);
    expect(events[0]?.sourceId).toBeUndefined();
  });

  it('writes a row for each event and guards a cell that a spreadsheet would run or split', async () => {
    const { run, fileText, events } = rig({ rows: [stored({ actorName: '=2+2', caseRef: 'A, "quoted"' }), stored({ actorName: 'Line\nbreak', action: 'auth.signin', sourceId: null, caseRef: null, actorRole: null, investigations: [] })] });
    await run({ actorId: ADMIN.id, action: 'graph.expand', result: 'success' });
    const text = await fileText();
    expect(text).toContain(quoted('2026-03-02T05:33:22.123Z', "'=2+2", 'Administrator', 'Expanded graph', 'graph.expand', 'A, "quoted"', 'demo', '', '', 'Success'));
    expect(text).toContain(quoted('2026-03-02T05:33:22.123Z', 'Line\nbreak', 'No role', 'Sign-in', 'auth.signin', '', '', '', '', 'Success'));
    expect(text).toContain(quoted('# action: Expanded graph (graph.expand)'));
    expect(events[0]?.detail).toEqual({ export: { format: 'csv', kind: 'audit-csv', from: TODAY, to: TODAY, actorId: ADMIN.id, action: 'graph.expand', result: 'success', rows: 2 } });
  });

  it('refuses a selection over the limit and stores nothing', async () => {
    const { run, exports, events } = rig({ rows: Array.from({ length: 10_001 }, () => stored()) });
    await expect(run()).rejects.toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'export-too-large', maxEvents: 10_000 } });
    expect([exports.rows, events]).toEqual([[], []]);
  });

  it('refuses a range the list refuses', async () => {
    const { run, exports } = rig();
    await expect(run({ from: '2026-01-01' })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(exports.rows).toEqual([]);
  });

  const expectNothingKept = ({ exports, directory }: ReturnType<typeof rig>): void => {
    expect(exports.rows.map((row) => [row.status, row.storageKey])).toEqual([['failed', null]]);
    expect(readdirSync(directory)).toEqual([]);
  };

  it('keeps no export and no file when its event cannot be written', async () => {
    const state = rig({ audit: 'refuses' });
    await expect(state.run()).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expectNothingKept(state);
  });

  it('keeps no export when the commit is rolled back', async () => {
    const state = rig({ commit: 'rolled back' });
    await expect(state.run()).rejects.toMatchObject({ code: 'EXPORT_FAILED' });
    expectNothingKept(state);
  });

  it.each([
    ['a type becomes hidden', (state: { hidden: string[] }) => void state.hidden.push('vault')],
    ['an investigation of an event is deleted or purged', (state: { live: unknown[] }) => void state.live.splice(0)],
    ['an investigation of an event moves to another source', (state: { live: { id: string; sourceId: string }[] }) => void state.live.splice(0, 1, { id: CASE, sourceId: 'second' })],
  ])('keeps nothing when %s while the file is made', async (_name, afterEvent) => {
    const state = rig({ afterEvent });
    await expect(state.run()).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    expectNothingKept(state);
  });

  it('keeps nothing when the person changed while the file was made', async () => {
    const state = rig();
    await expect(state.run({}, () => Promise.reject(new Error('changed')))).rejects.toMatchObject({ code: 'EXPORT_FAILED' });
    expectNothingKept(state);
  });
});

describe('a repeated create of an audit export', () => {
  const KEY = 'audit-export-key-0';
  const replayEvent = { action: 'request.replay', resourceType: 'audit.export.create' };

  it('answers the first result again, with its own event, and makes nothing new', async () => {
    const { call, exports, events } = rig();
    const first = await call(KEY);
    const second = await call(KEY);
    expect([first.replayed, second]).toEqual([false, { record: first.record, replayed: true }]);
    expect(exports.rows).toHaveLength(1);
    expect(events.map(({ action, result }) => [action, result])).toEqual([['audit.export.create', 'success'], ['request.replay', 'success']]);
    expect(events[1]).toMatchObject(replayEvent);
    expect(events[1]?.sourceId).toBeUndefined();
  });

  it('refuses the same key with another request', async () => {
    const { call, exports } = rig();
    await call(KEY);
    await expect(call(KEY, { action: 'graph.expand' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(exports.rows).toHaveLength(1);
  });

  it.each([
    ['their access was changed', (made: ReturnType<typeof rig>) => made.call(KEY, {}, undefined, { ...ADMIN, grantsVersion: 2 })],
    ['a type is hidden since', (made: ReturnType<typeof rig>) => (made.state.hidden.push('vault'), made.call(KEY))],
    ['an investigation of the file is gone', (made: ReturnType<typeof rig>) => (made.state.live.splice(0), made.call(KEY))],
    ['the file has expired', (made: ReturnType<typeof rig>) => made.exports.expireExport(made.exports.rows[0]?.id ?? '').then(() => made.call(KEY))],
  ])('is refused and recorded where %s', async (_name, again) => {
    const made = rig();
    await made.call(KEY);
    made.events.splice(0);
    await expect(again(made)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(made.events).toMatchObject([{ ...replayEvent, result: 'denied' }]);
  });

  it('answers nothing where the event of the repeat cannot be written', async () => {
    const { call } = rig({ audit: 'refuses replays' });
    await call(KEY);
    await expect(call(KEY)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });

  it('frees the key of a call that made nothing', async () => {
    const { call, exports } = rig();
    await expect(call(KEY, {}, () => Promise.reject(new Error('changed')))).rejects.toMatchObject({ code: 'EXPORT_FAILED' });
    expect((await call(KEY)).replayed).toBe(false);
    expect(exports.rows.map((row) => row.status)).toEqual(['failed', 'ready']);
  });
});
