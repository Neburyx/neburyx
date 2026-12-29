import { rmSync } from 'node:fs';
import { communityDecision, evidencePackListSchema, type AuditEvent, type AuditSink, type EvidencePackList, type EvidenceUnavailableReason, type PolicyProvider, type ProfileExtension } from '@neburyx/contracts';
import { createCaptureRoute, createListRoutes } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testSigner } from '@neburyx/ee-evidence/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { changingRule } from '../testing/changing-rule.js';
import { el, exportMapping, exportWebRoot, startExportRig, type ExportRigOptions } from '../testing/export-rig.js';
import { ruleDigestForTest } from '../testing/hidden-types-fixtures.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const json = { 'content-type': 'application/json' };

interface Setup {
  readonly unavailable?: Exclude<EvidenceUnavailableReason, 'not-in-this-edition'>;
  readonly role?: 'administrator' | 'investigator' | 'viewer';
  readonly retentionDays?: number;
  readonly denied?: { value: boolean };
  readonly grantsVersion?: () => number;
  readonly rig?: ExportRigOptions;
}

async function started(setup: Setup = {}) {
  const store = createStubEvidencePackStore();
  const audits: AuditEvent[] = [];
  const audit: AuditSink = {
    record: (event) => {
      audits.push(event);
      return Promise.resolve();
    },
  };
  const current = () => (setup.unavailable === undefined ? ({ ready: true, store, signer: testSigner } as const) : ({ ready: false, reason: setup.unavailable } as const));
  const extension: ProfileExtension = {
    name: 'evidence',
    routeGroups: [{ routes: [createCaptureRoute({ current, audit: () => audit }), ...createListRoutes({ current: () => (setup.unavailable === undefined ? { ready: true, store } : { ready: false, reason: setup.unavailable }), retentionDays: () => setup.retentionDays })] }],
  };
  const role = { value: 'investigator' as 'administrator' | 'investigator' | 'viewer' };
  const rig = await startExportRig({ extension, principal: () => ({ role: role.value }), ...(setup.denied === undefined ? {} : { deny: () => setup.denied?.value === true }), ...(setup.grantsVersion === undefined ? {} : { grantsVersion: setup.grantsVersion }), ...setup.rig });
  let sequence = 0;
  const capture = async (id: string, entities = [el('widget', 'W-1')]) => {
    sequence += 1;
    const made = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${id}/evidence-packs`, headers: { ...json, 'idempotency-key': `list-key-${String(sequence).padStart(8, '0')}-abc` }, payload: JSON.stringify({ entities }) });
    expect(made.statusCode).toBe(201);
    return (made.json() as { packId: string }).packId;
  };
  const list = (query = '', id?: string) => rig.app.inject({ url: `${id === undefined ? '/v1/evidence-packs' : `/v1/investigations/${id}/evidence-packs`}${query}` });
  return { rig, store, audits, capture, list, role };
}

const bodyOf = (response: { json(): unknown }): EvidencePackList => evidencePackListSchema.parse(response.json());
const errorOf = (response: { json(): unknown }) => (response.json() as { error: { code: string; details?: { maxPage?: number } } }).error;

const refusalSchema = z.strictObject({ error: z.looseObject({ traceId: z.string().min(1) }) });
const refusalOf = (response: { statusCode: number; json(): unknown }) => {
  const { traceId: _traceId, ...error } = refusalSchema.parse(response.json()).error;
  return { status: response.statusCode, error };
};

describe('the lists of evidence packs', () => {
  it('lists the caller’s packs newest first with the investigation’s title and reference, and the packs of one investigation alone', async () => {
    const { rig, capture, list } = await started({ retentionDays: 30 });
    const one = await rig.open();
    const two = await rig.open();
    const ids = [await capture(one.id), await capture(two.id), await capture(one.id)];
    const all = bodyOf(await list());
    expect(all.items).toHaveLength(3);
    expect(new Set(all.items.map((item) => item.packId))).toEqual(new Set(ids));
    expect(all.nextCursor).toBeNull();
    expect(all.count).toEqual({ value: 3, quality: 'exact', scope: 'evidence-packs' });
    const first = all.items[0];
    expect(first?.title).toBeTruthy();
    expect(first?.signature).toBe('signed');
    expect(first?.createdBy).toBeTruthy();
    expect(Date.parse(first?.retentionUntilUtc ?? '') - Date.parse(first?.createdAtUtc ?? '')).toBe(30 * 86_400_000);
    const times = all.items.map((item) => item.createdAtUtc);
    expect([...times].sort().reverse()).toEqual(times);
    const mine = bodyOf(await list('', one.id));
    expect(mine.items.map((item) => item.investigationId)).toEqual([one.id, one.id]);
    await rig.stop();
  });

  it('pages one at a time, once each, and refuses an edited cursor; later pages carry no count', async () => {
    const { rig, capture, list } = await started();
    const one = await rig.open();
    const ids = [await capture(one.id), await capture(one.id), await capture(one.id)];
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = bodyOf(await list(`?limit=1${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`));
      seen.push(...page.items.map((item) => item.packId));
      expect(page.count === undefined).toBe(pages > 0);
      if (pages === 0) expect(page.count?.quality).toBe('lowerBound');
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null);
    expect(seen.sort()).toEqual([...ids].sort());
    const page = bodyOf(await list('?limit=1'));
    const bad = await list(`?limit=1&cursor=${encodeURIComponent(`${page.nextCursor ?? ''}x`)}`);
    expect([bad.statusCode, errorOf(bad).code]).toEqual([409, 'CURSOR_INVALIDATED']);
    const other = await list(`?limit=2&cursor=${encodeURIComponent(page.nextCursor ?? '')}`, one.id);
    expect(other.statusCode).toBe(409);
    await rig.stop();
  });

  it.each([
    ['the list of all', false],
    ['the list of one investigation', true],
  ])('refuses the cursor of %s once the person\'s access changed, and gives the next page until then', async (_name, scoped) => {
    const version = { value: 1 };
    const { rig, capture, list } = await started({ grantsVersion: () => version.value });
    const one = await rig.open();
    await capture(one.id);
    await capture(one.id);
    const id = scoped ? one.id : undefined;
    const next = `?limit=1&cursor=${encodeURIComponent(bodyOf(await list('?limit=1', id)).nextCursor ?? '')}`;
    expect((await list(next, id)).statusCode).toBe(200);
    version.value = 2;
    expect(errorOf(await list(next, id)).code).toBe('CURSOR_INVALIDATED');
    await rig.stop();
  });

  it('checks the limit: 0, a fraction and text are invalid, more than 100 is over budget with the maximum', async () => {
    const { rig, list } = await started();
    for (const limit of ['0', '-1', '1.5', 'abc', '']) expect((await list(`?limit=${limit}`)).statusCode).toBe(400);
    const over = await list('?limit=101');
    expect(errorOf(over)).toMatchObject({ code: 'QUERY_BUDGET_EXCEEDED', details: { maxPage: 100 } });
    expect((await list('?limit=100')).statusCode).toBe(200);
    expect((await list('?extra=1')).statusCode).toBe(400);
    await rig.stop();
  });

  it('lists the packs of a closed investigation, never those of a deleted one or another person’s, and answers NOT_FOUND for a deleted or malformed investigation', async () => {
    const { rig, capture, list } = await started();
    const closing = await rig.open();
    const deleting = await rig.open();
    const closedPack = await capture(closing.id);
    await capture(deleting.id);
    const closed = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${closing.id}/status`, headers: json, payload: JSON.stringify({ status: 'closed', expectedVersion: closing.version }) });
    expect(closed.statusCode).toBe(200);
    const removed = await rig.app.inject({ method: 'DELETE', url: `/v1/investigations/${deleting.id}`, headers: { 'if-match': `"${deleting.version}"` } });
    expect(removed.statusCode).toBeLessThan(300);
    expect(bodyOf(await list()).items.map((item) => item.packId)).toEqual([closedPack]);
    expect((await list('', deleting.id)).statusCode).toBe(404);
    expect((await list('', 'not-an-id')).statusCode).toBe(404);
    await rig.stop();
  });

  it('answers EVIDENCE_UNAVAILABLE with the reason when the store is not ready, and an empty page with a zero count to a viewer, reading no source and writing no audit event', async () => {
    const down = await started({ unavailable: 'store-not-configured' });
    const refused = await down.list();
    expect([refused.statusCode, errorOf(refused).code]).toEqual([503, 'EVIDENCE_UNAVAILABLE']);
    expect((await down.list('?limit=0')).statusCode).toBe(400);
    await down.rig.stop();
    const { rig, capture, list, role, audits } = await started();
    const one = await rig.open();
    await capture(one.id);
    const auditsBefore = audits.length;
    const callsBefore = rig.executor.calls.length;
    role.value = 'viewer';
    const empty = bodyOf(await list());
    expect(empty).toEqual({ items: [], nextCursor: null, count: { value: 0, quality: 'exact', scope: 'evidence-packs' } });
    expect(bodyOf(await list('', one.id)).items).toEqual([]);
    role.value = 'investigator';
    expect(bodyOf(await list()).items).toHaveLength(1);
    expect(audits.length).toBe(auditsBefore);
    expect(rig.executor.calls.length).toBe(callsBefore);
    await rig.stop();
  });

  it('never lists a pack another person made, nor one whose source differs from its investigation’s', async () => {
    const { rig, store, capture, list } = await started();
    const one = await rig.open();
    const own = await capture(one.id);
    const stored = (await store.read(own))?.record;
    const bytes = (await store.read(own))?.bytes ?? new Uint8Array();
    if (stored === undefined) throw new Error('no pack');
    const { sizeBytes: _size, zipSha256: _zip, ...input } = stored;
    const given = { ...input, sourceIdentityHash: stored.sourceIdentityHash ?? 'a'.repeat(64), policyVersion: stored.policyVersion ?? 'v' };
    await store.append({ ...given, packId: 'foreign-1', createdBy: 'another-person', createdAtUtc: '2030-01-01T00:00:00.000Z' }, [bytes]);
    await store.append({ ...given, packId: 'moved-1', sourceId: 'another-source', createdAtUtc: '2030-01-02T00:00:00.000Z' }, [bytes]);
    expect(bodyOf(await list()).items.map((item) => item.packId)).toEqual([own]);
    await rig.stop();
  });

  it('lists a pack whose stored copy was found changed as stored-copy-changed, and the others as signed, and ignores a finding of a pack that is not there', async () => {
    const { rig, store, capture, list } = await started();
    const one = await rig.open();
    const first = await capture(one.id);
    const second = await capture(one.id);
    await store.recordFinding(first);
    await store.recordFinding('purged-1');
    const states = new Map(bodyOf(await list()).items.map((item) => [item.packId, item.signature]));
    expect(states).toEqual(new Map([[first, 'stored-copy-changed'], [second, 'signed']]));
    await rig.stop();
  });

  it('stops after five store pages, answers what it found with a cursor and a lower-bound count, and goes on from there', async () => {
    const { rig, store, capture, list } = await started();
    const one = await rig.open();
    const own = await capture(one.id);
    const stored = (await store.read(own))?.record;
    const bytes = (await store.read(own))?.bytes ?? new Uint8Array();
    if (stored === undefined) throw new Error('no pack');
    const { sizeBytes: _size, zipSha256: _zip, ...input } = stored;
    const given = { ...input, sourceIdentityHash: stored.sourceIdentityHash ?? 'a'.repeat(64), policyVersion: stored.policyVersion ?? 'v' };
    // seven newer packs of a source that is not the investigation's: each is dropped by the label check
    for (let index = 0; index < 7; index += 1) await store.append({ ...given, packId: `moved-${index}`, sourceId: 'another-source', createdAtUtc: `2030-01-0${index + 1}T00:00:00.000Z` }, [bytes]);
    const first = bodyOf(await list('?limit=1'));
    expect(first.items).toEqual([]);
    expect(first.nextCursor).not.toBeNull();
    expect(first.count).toEqual({ value: 0, quality: 'lowerBound', scope: 'evidence-packs' });
    const second = bodyOf(await list(`?limit=1&cursor=${encodeURIComponent(first.nextCursor ?? '')}`));
    expect(second.items.map((item) => item.packId)).toEqual([own]);
    expect(second.nextCursor).toBeNull();
    await rig.stop();
  });

  it('names the investigation of a pack by the plain title once a rule hides a type, and by the made one before', async () => {
    const rule = changingRule(exportMapping());
    const person = { role: 'investigator' as const, grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
    const { rig, capture, list } = await started({ retentionDays: 30, rig: { policy: rule.policy, declaredTypesOf: rule.declaredTypesOf, principal: () => person } });
    const one = await rig.open();
    await capture(one.id);
    const titles = async () => [...bodyOf(await list()).items, ...bodyOf(await list('', one.id)).items].map((item) => item.title);
    const made = await titles();
    expect(made).toHaveLength(2);
    expect(made).not.toContain('Investigation');
    rule.change({ entityTypes: ['gadget'], relationshipTypes: [] });
    expect(await titles()).toEqual(['Investigation', 'Investigation']);
    await rig.stop();
  });

  it('lists no pack of an own investigation whose source can no longer be read', async () => {
    const denied = { value: false };
    const { rig, capture, list } = await started({ denied });
    const one = await rig.open();
    const own = await capture(one.id);
    denied.value = true;
    expect(bodyOf(await list()).items, 'the whole list once the source is refused').toEqual([]);
    denied.value = false;
    expect(bodyOf(await list()).items.map((item) => item.packId)).toEqual([own]);
    await rig.stop();
  });

  it('answers the list of one investigation as an unknown one once its source can no longer be read, and lists it again after', async () => {
    const denied = { value: false };
    const { rig, capture, list } = await started({ denied });
    const one = await rig.open();
    const own = await capture(one.id);
    const listed = async () => bodyOf(await list('', one.id)).items.map((item) => item.packId);
    const answered = async (investigationId: string) => refusalOf(await list('', investigationId));
    expect(await listed()).toEqual([own]);
    denied.value = true;
    expect((await list('', one.id)).statusCode, 'the list of one investigation once its source is refused').toBe(404);
    const refused = await answered(one.id);
    expect(refused.error.code).toBe('NOT_FOUND');
    expect(refused).toEqual(await answered('0192f000-0000-7000-8000-00000000dead'));
    denied.value = false;
    expect(await listed()).toEqual([own]);
    await rig.stop();
  });

  it('tells a refusal that holds more than the error from one that holds the error alone', () => {
    const answer = (body: object) => ({ statusCode: 404, json: () => body });
    const error = { code: 'NOT_FOUND', traceId: 'one' };
    expect(() => refusalOf(answer({ error, items: [] }))).toThrow('items');
    expect(refusalOf(answer({ error: { ...error, items: [] } }))).not.toEqual(refusalOf(answer({ error })));
    expect(refusalOf(answer({ error: { ...error, traceId: 'two' } }))).toEqual(refusalOf(answer({ error })));
  });

  it('answers NOT_FOUND for the packs of an investigation that is not the caller’s', async () => {
    const { rig, list } = await started();
    const response = await list('', '0192f000-0000-7000-8000-00000000dead');
    expect(response.statusCode).toBe(404);
    await rig.stop();
  });
});

describe('the lists after an element of a pack stops being answered to a person a type is hidden from', () => {
  const policy: PolicyProvider = {
    authorizeSource: () => Promise.resolve({ allowed: true }),
    decidePerson: () => Promise.resolve({ ...communityDecision(), policyVersion: 'investigator.g1' }),
    decideSource: () => Promise.resolve({ ...communityDecision(), restrictedEntityTypes: ['secret'], sensitiveGrant: false, policyVersion: 'investigator.g1.s0.m0' }),
  };

  it('keep the same rows, each with the facts of the pack and nothing from an element', async () => {
    const gone = new Set<string>();
    const declaredTypesOf = () => ({ entityTypes: new Set(['widget', 'gadget', 'secret']), relationshipTypes: new Set(['MADE_FROM']), ruleDigestOf: ruleDigestForTest });
    const { rig, capture, list } = await started({ retentionDays: 30, rig: { policy, declaredTypesOf, widgets: (id) => !gone.has(id) } });
    const one = await rig.open();
    await capture(one.id, [el('widget', 'W-1'), el('widget', 'W-2')]);
    const rows = async () => [bodyOf(await list()).items, bodyOf(await list('', one.id)).items];
    const before = await rows();
    gone.add('W-2');
    const reads = rig.executor.calls.length;
    const after = await rows();
    expect(after).toEqual(before);
    for (const items of after) {
      expect(items.map((item) => Object.keys(item).sort())).toEqual([['allowanceTag', 'createdAtUtc', 'createdBy', 'investigationId', 'packId', 'ref', 'retentionUntilUtc', 'reusable', 'signature', 'sizeBytes', 'sourceId', 'sourceTag', 'title']]);
      expect(JSON.stringify(items)).not.toContain('W-2');
    }
    expect(rig.executor.calls).toHaveLength(reads);
    await rig.stop();
  });
});
