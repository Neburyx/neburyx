import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { TransactionNotCommittedError } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterEach, describe, expect, it } from 'vitest';
import { UnrecordedRules } from '../errors.js';
import type { StoredAuditView } from '../db/audit-view-repository.js';
import { createExportFileStore } from '../exports/store.js';
import type { AuditEvent, Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { makeExportDirectory } from '../testing/export-directory.js';
import { DECLARED, hiddenMapping, ruleDigestForTest } from '../testing/hidden-types-fixtures.js';
import { memoryExports } from '../testing/memory-exports.js';
import { createExportService } from '../exports/export-service.js';
import { createAuditExport, createAuditFileCheck } from './admin-export.js';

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
  /** The process may not serve the source by its rules. */
  readonly unrecorded?: boolean;
  /** The first answer saved for the key fails. */
  readonly keyFailsOnce?: boolean;
}

function rig(options: Options = {}) {
  let days = 7;
  const directory = makeExportDirectory();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  made.push(directory);
  const exports = memoryExports({ investigations: [], isDeleted: () => false });
  const events: AuditEvent[] = [];
  const state = { live: [{ id: CASE, sourceId: 'demo' }], hidden: [] as string[] };
  const roles = createRolePolicy();
  let saves = 0;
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
      countTrail: () => Promise.resolve({ events: 0, requests: 0 }),
      listTrailMonths: () => Promise.resolve([]),
      liveInvestigations: () => Promise.resolve(state.live),
      finishIdempotent: (...args: Parameters<typeof exports.finishIdempotent>) => ((saves += 1) === 1 && options.keyFailsOnce === true ? Promise.reject(new Error('not saved')) : exports.finishIdempotent(...args)),
    },
    files: createExportFileStore(directory),
    mapping,
    declaredTypesOf: (id) => ({ ...DECLARED(id), ruleDigestOf: ruleDigestForTest, confirmRules: () => (options.unrecorded === true ? Promise.reject(new UnrecordedRules()) : Promise.resolve()) }),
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
    retentionDays: () => Promise.resolve(days),
  });
  let keys = 0;
  const keep = (next: number) => void (days = next);
  const call = (key: string, request: object = {}, confirm: () => Promise<void> = () => Promise.resolve(), principal: Principal = ADMIN) => create({ principal, traceId: 'trace', confirm, key, fingerprint: JSON.stringify(request), request: { from: TODAY, to: TODAY, ...request } });
  const run = async (request: object = {}, confirm?: () => Promise<void>) => (await call(`audit-export-key-${(keys += 1)}`, request, confirm)).record;
  const fileText = async (): Promise<string> => {
    const [row] = exports.rows;
    const bytes = await createExportFileStore(directory).read(row?.storageKey ?? '');
    return bytes?.toString('utf8') ?? '';
  };
  return { run, call, keep, state, exports, events, directory, fileText };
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
    expect(text).toContain(quoted('2026-03-02T05:33:22.123Z', "'=2+2", 'Administrator', 'Expanded graph', 'graph.expand', 'A, "quoted"', 'demo', '', '', 'success'));
    expect(text).toContain(quoted('2026-03-02T05:33:22.123Z', 'Line\nbreak', 'No role', 'Sign-in', 'auth.signin', '', '', '', '', 'success'));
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

  it('makes no file where the rules of a source cannot be told', async () => {
    const state = rig({ unrecorded: true });
    await expect(state.run()).rejects.toMatchObject({ code: 'CONFLICT' });
    expectNothingKept(state);
  });

  it('keeps nothing when the person changed while the file was made', async () => {
    const state = rig();
    await expect(state.run({}, () => Promise.reject(new Error('changed')))).rejects.toMatchObject({ code: 'EXPORT_FAILED' });
    expectNothingKept(state);
  });
});

describe('what an audit export keeps of its request', () => {
  it('records a filter for an action only where it is the code of a known one', async () => {
    const { run, events } = rig();
    await run({ action: 'graph.expand' });
    await run({ action: 'Jane Example 555-0100' });
    expect(events.map((event) => event.detail?.export?.action)).toEqual(['graph.expand', 'unrecognized']);
  });
});

describe('a repeated create of an audit export', () => {
  const KEY = 'audit-export-key-0';
  const replayEvent = { action: 'request.replay', resourceType: 'audit.export.create' };

  it('answers the first result again, with its own event, and makes nothing new', async () => {
    const { call, keep, exports, events } = rig();
    const first = await call(KEY);
    // the date the first file was given stands, whatever the retention is by now
    keep(30);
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

  it('keeps the answer for the key when saving it fails once', async () => {
    const { call, exports } = rig({ keyFailsOnce: true });
    const first = await call(KEY);
    expect(await call(KEY)).toEqual({ record: first.record, replayed: true });
    expect(exports.rows).toHaveLength(1);
  });

  it('frees the key of a call that made nothing', async () => {
    const { call, exports } = rig();
    await expect(call(KEY, {}, () => Promise.reject(new Error('changed')))).rejects.toMatchObject({ code: 'EXPORT_FAILED' });
    expect((await call(KEY)).replayed).toBe(false);
    expect(exports.rows.map((row) => row.status)).toEqual(['failed', 'ready']);
  });
});

describe('the download of an audit export', () => {
  const held = async () => {
    const made = rig();
    await made.run();
    const [row] = made.exports.rows;
    if (row === undefined) throw new Error('no export');
    return { ...made, row };
  };
  const check = (made: Awaited<ReturnType<typeof held>>, principal: Principal = ADMIN, options: { readonly unrecorded?: boolean } = {}) =>
    createAuditFileCheck({
      store: { liveInvestigations: () => Promise.resolve(made.state.live) },
      mapping,
      declaredTypesOf: (id) => ({ ...DECLARED(id), ruleDigestOf: ruleDigestForTest, confirmRules: () => (options.unrecorded === true ? Promise.reject(new UnrecordedRules()) : Promise.resolve()) }),
      policy: {
        ...createRolePolicy(),
        decideSource: async (request) => {
          const answer = await createRolePolicy().decideSource?.(request);
          if (answer === undefined) throw new Error('expected a decision');
          return answer.allowed ? { ...answer, restrictedEntityTypes: [...made.state.hidden] } : answer;
        },
      },
    })(principal, made.row);
  const gone = { reason: 'access-changed', keepsFile: false, result: 'denied' };

  it('is allowed while nothing that decided the file has changed, a renamed person included', async () => {
    const made = await held();
    expect(await check(made)).toBeUndefined();
    expect(await check(made, { ...ADMIN, displayName: 'Another Name' })).toBeUndefined();
  });

  it.each([
    ['the role is lost', { ...ADMIN, role: 'investigator' as const }],
    ['a grant is removed', { ...ADMIN, grantsVersion: 2, grants: [] }],
  ])('is refused and the file dropped where %s', async (_name, principal) => {
    expect(await check(await held(), principal)).toEqual(gone);
  });

  it.each([
    ['a type is hidden since', (state: { hidden: string[] }) => void state.hidden.push('vault')],
    ['an investigation is deleted or purged', (state: { live: unknown[] }) => void state.live.splice(0)],
    ['an investigation moved to another source', (state: { live: { id: string; sourceId: string }[] }) => void state.live.splice(0, 1, { id: CASE, sourceId: 'second' })],
  ])('is refused and the file dropped where %s', async (_name, change) => {
    const made = await held();
    change(made.state);
    expect(await check(made)).toEqual(gone);
  });

  it('keeps the file and hands out nothing where the rules of a source cannot be told', async () => {
    expect(await check(await held(), ADMIN, { unrecorded: true })).toEqual({ reason: 'access-changed', keepsFile: true, result: 'refused' });
  });
});

describe('the download of an audit export while something changes', () => {
  interface During {
    /** Runs while the event of the download is written. */
    readonly event?: (made: ReturnType<typeof rig>) => void;
    readonly stillAllowed?: () => Promise<boolean>;
    readonly masked?: boolean;
    readonly fails?: boolean;
  }
  const download = async (during: During = {}) => {
    const made = rig();
    await made.run();
    const roles = createRolePolicy();
    const service = createExportService({
    retentionDays: () => Promise.resolve(7),
      store: made.exports, files: createExportFileStore(made.directory), mapping,
      audit: { record: () => { during.event?.(made); return Promise.resolve(); } },
      refusalAudit: { record: () => Promise.resolve() },
      auditFiles: createAuditFileCheck({
        store: { liveInvestigations: () => (during.fails === true ? Promise.reject(new Error('database')) : Promise.resolve(made.state.live)) },
        mapping,
        // a property of the source marked as personal since the file was made
        declaredTypesOf: (id) => ({ ...DECLARED(id), ruleDigestOf: ruleDigestForTest, confirmRules: () => Promise.resolve(), ...(during.masked === true ? { personalMarks: { digestOf: () => 'marked-since' } } : {}) }),
        policy: roles,
      }),
      logger: { warn: () => undefined },
    } as unknown as Parameters<typeof createExportService>[0]);
    const id = made.exports.rows[0]?.id ?? '';
    const sent = service.download({ traceId: 'trace', principal: ADMIN, id, ...(during.stillAllowed === undefined ? {} : { stillAllowed: during.stillAllowed }) });
    return { sent, row: () => made.exports.rows[0]?.status };
  };
  const refused = { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } };

  it('sends the file while nothing changes', async () => {
    expect((await (await download()).sent).bytes.length).toBeGreaterThan(0);
  });

  it.each([
    ['an investigation of the file goes while the event is written', { event: (made: ReturnType<typeof rig>) => void made.state.live.splice(0) }, 'expired'],
    ['a masking rule changed', { masked: true }, 'expired'],
    ['the person was disabled or signed out', { stillAllowed: () => Promise.resolve(false) }, 'ready'],
  ] as const)('sends nothing where %s', async (_name, during, status) => {
    const { sent, row } = await download(during);
    await expect(sent).rejects.toMatchObject(refused);
    expect(row()).toBe(status);
  });

  it('sends nothing and keeps the file where the check cannot be made', async () => {
    const { sent, row } = await download({ fails: true });
    await expect(sent).rejects.toThrow('database');
    expect(row()).toBe('ready');
  });
});

describe('the record of an audit export that is no longer a file', () => {
  const made = async (status: 'expired' | 'past its date' | 'never made') => {
    const built = rig();
    await built.run();
    const id = built.exports.rows[0]?.id ?? '';
    if (status === 'expired') await built.exports.expireExport(id);
    const refusals: unknown[] = [];
    const service = createExportService({
      retentionDays: () => Promise.resolve(7),
      store:
        status === 'expired'
          ? built.exports
          : { ...built.exports, readExport: async (...args: Parameters<typeof built.exports.readExport>) => {
              const found = await built.exports.readExport(...args);
              if (found === undefined) return undefined;
              return status === 'past its date' ? { ...found, expiredNow: true } : { ...found, row: { ...found.row, status: 'failed' as const, heldReferences: null } };
            } },
      files: createExportFileStore(built.directory),
      mapping,
      audit: { record: () => Promise.resolve() },
      refusalAudit: { record: (event: unknown) => (refusals.push(event), Promise.resolve()) },
      auditFiles: createAuditFileCheck({
        store: { liveInvestigations: () => Promise.resolve(built.state.live) },
        mapping,
        declaredTypesOf: (source) => ({ ...DECLARED(source), ruleDigestOf: ruleDigestForTest, confirmRules: () => Promise.resolve() }),
        policy: createRolePolicy(),
      }),
      logger: { warn: () => undefined },
    } as unknown as Parameters<typeof createExportService>[0]);
    return { read: (principal: Principal) => service.get({ traceId: 'trace', principal, id }), refusals };
  };

  it.each(['expired', 'past its date', 'never made'] as const)('is refused to a maker who is no longer an Administrator, and recorded, where it is %s', async (status) => {
    const { read, refusals } = await made(status);
    const outcome = await read({ ...ADMIN, role: 'investigator' }).catch((error: unknown) => error);
    expect(outcome).toMatchObject({ code: 'ACCESS_DENIED', details: { reason: 'access-changed' } });
    expect(refusals).toMatchObject([{ action: 'audit.export.download', result: 'denied', actorId: ADMIN.id }]);
  });

  it.each(['expired', 'past its date', 'never made'] as const)('is still told to the Administrator who made it where it is %s', async (status) => {
    const { read, refusals } = await made(status);
    expect(await read(ADMIN)).toMatchObject({ status: status === 'never made' ? 'failed' : 'expired', filename: null, sizeBytes: null });
    expect(refusals).toEqual([]);
  });
});
