import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { entityViewKey, EXTENSION_STREAM_MEDIA_TYPE, type AuditEvent, type EvidencePackStore } from '@neburyx/contracts';
import { createCaptureRoute, createPackDownloadRoute, createPackReadRoute } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testSigner } from '@neburyx/ee-evidence/testing';
import { createEnterpriseExtension, createInlineCheckRunner, createMemoryAssistantPendingStore, createMemoryAssistantRunStore, createMemoryAssistantThreadStore } from '@neburyx/ee-ask';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { fileQueryDepsOf } from '../gate/file-query.js';
import type { ExecuteCall } from '../gate/executor.js';
import { documentsRulesRefusal } from '../testing/openapi-refusals.js';
import { packMappingText, PACKS } from '../testing/pack-fixtures.js';
import { DONE as DELIVERY_DONE, ROUTE_TO_W1, SUMMARY } from '../testing/ai-delivery-paths.js';
import { startDeliveryRig, type DeliveryRigOptions } from '../testing/ai-delivery-rig.js';
import { packRig, type PackRig } from '../testing/agent-pack-rig.js';
import { createAgentScript } from '../testing/agent-script.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';
import { makeAskFolder, removeAskFolders } from '../testing/ask-folder.js';
import { typologyFile } from '../testing/assistant-turns.js';
import { changingRecord, DISTURBED, disturbingEachRead } from '../testing/changing-record.js';
import { el, exportMapping, exportWebRoot, startExportRig, type ExportRig, type ExportRigOptions } from '../testing/export-rig.js';
import { LOCAL_PRINCIPAL, TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { parseMapping } from '../mapping/load.js';
import type { ReadRecordedRules } from '../type-rules/against-record.js';
import { declaredTypesIn } from './source-decision.js';

afterAll(() => {
  rmSync(exportWebRoot, { recursive: true, force: true });
  removeAskFolders();
});

/** The shipped role policy, which gives the person no grant of the source once `end` is called. */
function endingPolicy() {
  const role = createRolePolicy({ typeRestrictionsOf: () => undefined });
  const { decideSource } = role;
  if (decideSource === undefined) throw new Error('the role policy decides on a source');
  let ended = false;
  const refused = { allowed: false as const, reason: 'no-grant' as const };
  return {
    end: (): void => void (ended = true),
    policy: {
      ...role,
      authorizeSource: (request: Parameters<typeof role.authorizeSource>[0]) => (ended ? Promise.resolve(refused) : role.authorizeSource(request)),
      decideSource: (request: Parameters<typeof decideSource>[0]) => (ended ? Promise.resolve(refused) : decideSource(request)),
    },
  };
}

const deniedIn = (events: readonly AuditEvent[]) => events.filter((event) => event.result === 'denied');

describe.each(PACKS.map((pack) => [pack] as const))('an agent run on the %s pack while the record of the rules changes', (pack) => {
  async function held() {
    const sourceId = parseMapping(packMappingText(pack), 'neburyx.yaml').sources[0]?.id ?? '';
    const record = changingRecord(sourceId);
    let release: () => void = () => undefined;
    const rig = await packRig(pack, {}, new Promise<void>((resolve) => (release = resolve)), undefined, { file: { text: packMappingText(pack), role: 'investigator', record: record.read } });
    return { rig, record, release };
  }
  /** The row of an ended run, read from the store: the run's status is refused while the record differs. */
  const endedRow = async (rig: PackRig, runId: string) => {
    await vi.waitFor(() => expect(['running', 'waiting']).not.toContain(rig.store.rows.get(runId)?.state), { timeout: 10_000, interval: 10 });
    await vi.waitFor(() => expect(rig.events(runId).map((event) => event.action)).toContain('agent.run.closed'));
    return rig.store.rows.get(runId);
  };

  it('refuses the read in progress and every later one, ends as a failed run and not as lost access, and keeps no result', async () => {
    const { rig, record, release } = await held();
    const runId = await rig.begin();
    await vi.waitFor(() => expect(rig.gateCalls.length).toBeGreaterThan(0));
    record.differ();
    const calls = rig.gateCalls.length;
    release();

    const row = await endedRow(rig, runId);
    expect(row).toMatchObject({ state: 'failed', cause: 'dispatch-error', entries: [], leads: [] });
    expect(rig.gateCalls).toHaveLength(calls);
    expect(deniedIn(rig.durable)).toEqual([]);
    expect(deniedIn(rig.app.events)).toEqual([]);
    const refused = await rig.result(runId);
    expect(refused.statusCode).toBe(503);
    expect(refused.json()).toMatchObject({ error: { code: 'SOURCE_UNAVAILABLE', details: { reason: 'unreachable' } } });

    record.restore();
    expect(await rig.status(runId)).toMatchObject({ state: 'failed', cause: 'dispatch-error' });
    expect((await rig.result(runId)).statusCode).toBe(404);
    await rig.stop();
  });

  it('ends as a failed run and not as lost access when the record cannot be read after a read was sent, and says that failure to whoever asks', async () => {
    const { rig, record, release } = await held();
    const runId = await rig.begin();
    await vi.waitFor(() => expect(rig.gateCalls.length).toBeGreaterThan(0));
    record.fail();
    release();

    expect(await endedRow(rig, runId)).toMatchObject({ state: 'failed', cause: 'dispatch-error', entries: [], leads: [] });
    expect(deniedIn([...rig.durable, ...rig.app.events])).toEqual([]);
    for (const url of [`${rig.url}/${runId}`, `${rig.url}/${runId}/result`]) {
      const refused = await rig.app.app.inject({ url });
      expect(refused.statusCode, refused.body).toBe(500);
      expect(refused.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
    }

    record.restore();
    expect(await rig.status(runId)).toMatchObject({ state: 'failed', cause: 'dispatch-error' });
    expect((await rig.result(runId)).statusCode).toBe(404);
    await rig.stop();
  });

  /** A run whose first pattern call waits for the investigator: any share of the reads left is heavy. */
  async function waiting() {
    const sourceId = parseMapping(packMappingText(pack), 'neburyx.yaml').sources[0]?.id ?? '';
    const record = changingRecord(sourceId);
    const rig = await packRig(pack, { NEBURYX_AGENT_HEAVY_STEP_PERCENT: '1' }, undefined, undefined, { file: { text: packMappingText(pack), role: 'investigator', record: record.read } });
    const runId = await rig.begin();
    await vi.waitFor(() => expect(rig.store.rows.get(runId)?.state).toBe('waiting'), { timeout: 10_000, interval: 10 });
    return { rig, record, runId };
  }

  it('ends a waiting run as failed and not as lost access when its own check cannot read the record', async () => {
    const { rig, record, runId } = await waiting();
    record.fail();

    expect(await endedRow(rig, runId)).toMatchObject({ state: 'failed', cause: 'dispatch-error' });
    expect(deniedIn([...rig.durable, ...rig.app.events])).toEqual([]);
    record.restore();
    expect((await rig.result(runId)).statusCode).toBe(404);
    await rig.stop();
  }, 20_000);

  it.each(['fail', 'differ'] as const)('refuses the description of a waiting step and the decision on it whichever read of the record goes wrong (%s), leaves the step waiting and takes the decision afterwards', async (how) => {
    const { rig, record, runId } = await waiting();
    const url = `${rig.url}/${runId}/continuation`;
    const refused = (answer: { statusCode: number; body: string; json: () => unknown }, nth: number) => {
      expect(answer.statusCode, `read ${nth}: ${answer.body}`).toBe(DISTURBED[how].status);
      expect(answer.json()).toMatchObject({ error: { code: DISTURBED[how].code } });
      expect(rig.store.rows.get(runId)).toMatchObject({ state: 'waiting' });
      expect(rig.store.rows.get(runId)?.waitDecision).toBeUndefined();
    };

    const described = await disturbingEachRead(record, how, () => rig.app.app.inject({ url }), refused);
    expect(described.statusCode, described.body).toBe(200);
    const { waitId } = described.json<{ waitId: string }>();
    const decided = await disturbingEachRead(record, how, () => rig.app.app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload: { waitId, decision: 'decline' } }), refused);
    expect(decided.statusCode, decided.body).toBe(202);
    // the run goes on from the decision: it ends, or waits on its next heavy call
    await vi.waitFor(() => expect(rig.store.rows.get(runId)?.wait?.id).not.toBe(waitId), { timeout: 10_000, interval: 10 });
    expect(rig.store.rows.get(runId)?.cause).toBeUndefined();
    expect(deniedIn([...rig.durable, ...rig.app.events])).toEqual([]);
    expect(rig.events(runId).map((event) => event.action)).not.toContain('agent.run.decision-refused');
    await rig.stop();
  }, 20_000);

  it('gives no result when the record changes while the run is being closed', async () => {
    const sourceId = parseMapping(packMappingText(pack), 'neburyx.yaml').sources[0]?.id ?? '';
    const record = changingRecord(sourceId);
    const rig = await packRig(pack, {}, undefined, (deps) => {
      const durable = deps.durable;
      Object.assign(deps, {
        durable: () => {
          const sink = durable();
          return sink && { record: (...given: Parameters<typeof sink.record>) => {
            if (given[0].action === 'agent.run.closed') record.differ();
            return sink.record(...given);
          } };
        },
      });
    }, { file: { text: packMappingText(pack), role: 'investigator', record: record.read } });
    const runId = await rig.begin();

    await vi.waitFor(() => expect(rig.events(runId).map((event) => event.action)).toContain('agent.run.expired'), { timeout: 10_000, interval: 10 });
    await vi.waitFor(() => expect(rig.store.rows.get(runId)?.state).toBe('failed'));
    expect(rig.store.rows.get(runId)).toMatchObject({ cause: 'dispatch-error', recordCleared: true, entries: [], leads: [] });
    record.restore();
    expect((await rig.result(runId)).statusCode).toBe(404);
    await rig.stop();
  });
});

describe('the start of a run while the record of the rules cannot be read for a moment', () => {
  const pack = PACKS[0];

  /** Starts over the pack's first entity, each with what it was answered and what it recorded as refused. */
  async function starting() {
    const sourceId = parseMapping(packMappingText(pack), 'neburyx.yaml').sources[0]?.id ?? '';
    const record = changingRecord(sourceId);
    const ending = endingPolicy();
    const rig = await packRig(pack, {}, undefined, undefined, { policy: ending.policy, file: { text: packMappingText(pack), role: 'investigator', record: record.read } });
    const selection = [entityViewKey({ sourceId, entityType: rig.shape.anchor.type, stableId: 'S-1' })];
    const refused = () => [...rig.durable, ...rig.app.events].filter((event) => event.action === 'agent.run.refused');
    const start = async (answered: () => void = () => undefined) => {
      const before = refused().length;
      const answer = await rig.app.app.inject({ method: 'POST', url: rig.url, headers: { 'content-type': 'application/json', 'idempotency-key': `agent-run-${randomUUID()}` }, payload: { sourceId, selection } });
      const recorded = refused().slice(before).map((event) => event.result);
      answered();
      if (answer.statusCode === 200) await rig.ended(answer.json<{ runId: string }>().runId);
      return { status: answer.statusCode, reason: answer.json<{ error?: { details?: { reason?: string } } }>().error?.details?.reason, recorded };
    };
    return { rig, record, ending, start };
  }

  it('answers and records a lost grant the same whether the record of the rules can be read, cannot be, or holds other rules', async () => {
    const { rig, record, ending, start } = await starting();
    ending.end();

    const answers = [await start()];
    record.fail();
    answers.push(await start());
    record.differ();
    answers.push(await start());

    const lost = { status: 503, reason: 'run-source-unavailable', recorded: ['denied'] };
    expect(answers).toEqual([lost, lost, lost]);
    await rig.stop();
  });

  it('records a start that the rules refuse as failed or refused, never as a refusal of the person', async () => {
    const { rig, record, start } = await starting();

    // rules that differ are refused where the scope check answers them, and fail a check that throws on them
    for (const [how, results] of [['fail', ['failed']], ['differ', ['failed', 'refused']]] as const) {
      const recorded = new Set<string>();
      for (let at = 1, reached = true; reached; at += 1) {
        const disturbed = record.disturb(at, how);
        const answer = await start(() => {
          reached = disturbed.reached();
          // a read the start did not come to is not left to fail the watch of the run
          record.disturb(Number.MAX_SAFE_INTEGER, how);
        });
        for (const each of answer.recorded) recorded.add(each);
      }
      expect([...recorded].sort(), how).toEqual(results);
    }
    await rig.stop();
  });

  it('is never answered as a selection that names nothing, at whichever read of the record it fails, and the same key starts the run afterwards', async () => {
    const source = parseMapping(packMappingText(pack), 'neburyx.yaml').sources[0];
    const sourceId = source?.id ?? '';
    const record = changingRecord(sourceId);
    let reads = 0;
    let failing = 0;
    const read: ReadRecordedRules = (asked) => (++reads === failing ? Promise.reject(new Error('the database is down')) : record.read(asked));
    const rig = await packRig(pack, {}, undefined, undefined, { file: { text: packMappingText(pack), role: 'investigator', record: read } });
    const selection = [entityViewKey({ sourceId, entityType: rig.shape.anchor.type, stableId: 'S-1' })];
    const start = (key: string) => rig.app.app.inject({ method: 'POST', url: rig.url, headers: { 'content-type': 'application/json', 'idempotency-key': key }, payload: { sourceId, selection } });

    const answers: number[] = [];
    for (let at = 1, reached = true; reached; at += 1) {
      const key = `agent-run-${randomUUID()}`;
      failing = reads + at;
      const first = await start(key);
      reached = reads >= failing;
      failing = 0;
      answers.push(first.statusCode);
      const again = first.statusCode === 200 ? first : await start(key);
      expect(again.statusCode, `read ${at}: ${again.body}`).toBe(200);
      await rig.ended(again.json<{ runId: string }>().runId);
    }
    expect(answers).not.toContain(400);
    await rig.stop();
  });
});

const UNREACHABLE = { error: { code: 'SOURCE_UNAVAILABLE', details: { reason: 'unreachable' } } };
const entity = el('widget', 'W-1');
const VIEW_EXPORT = { kind: 'view', format: 'json', entities: [entity], edges: [], aggregates: [], derived: [] };
const TABLE_EXPORT = { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', 'type'], rows: [entity] };
/** The last read of the source an export makes is followed by the event of this action and by no other read. */
const LAST_READ_ACTION = 'entity.degree_preview';

/** The application with the evidence routes over a pack store in memory, its record changing when a test says so. */
async function filesRig(policy: ExportRigOptions['policy'] = createRolePolicy({ typeRestrictionsOf: () => undefined })) {
  const record = changingRecord();
  const at: { action?: string; signing?: boolean; storing?: boolean; onSigning?: () => void } = {};
  const inner = createStubEvidencePackStore();
  const store: EvidencePackStore = {
    ...inner,
    append: (input, chunks, inTransaction) => {
      if (at.storing === true) record.differ();
      return inner.append(input, chunks, inTransaction);
    },
  };
  const signer = { ...testSigner, sign: (...given: Parameters<typeof testSigner.sign>) => (at.signing === true && record.differ(), at.onSigning?.(), testSigner.sign(...given)) };
  const durable: AuditEvent[] = [];
  const sink = { record: async (event: AuditEvent) => void durable.push(event) };
  const current = () => ({ ready: true as const, store, signer });
  const deps = { current, durable: () => sink, logger: () => undefined };
  const rig = await startExportRig({
    extension: { name: 'evidence', routeGroups: [{ routes: [createCaptureRoute({ current, audit: () => sink }), createPackReadRoute(deps), createPackDownloadRoute(deps)] }] },
    previewOn: true,
    policy,
    declaredTypesOf: declaredTypesIn(exportMapping(), TEST_REFERENCE_KEYS.ruleVersion, record.read),
    principal: () => ({ role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] }),
    failAudit: (action) => (action === at.action && record.differ(), false),
  });
  const investigation = await rig.open();
  const exportOf = (body: object, key = rig.newKey()) => rig.create(investigation.id, body, key);
  const capture = (key = rig.newKey()) => rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { 'content-type': 'application/json', 'idempotency-key': key }, payload: { entities: [entity], edges: [] } });
  const write = rig.files.write.bind(rig.files);
  const writes = vi.fn(write);
  rig.files.write = writes;
  /** Every event of the application: of the queue, of the store's own transaction and of the durable writer of the packs. */
  const events = () => [...rig.events, ...durable];
  const kept = async () => ({ ready: rig.store.exports.rows.filter((row) => row.status === 'ready').length, files: (await rig.files.list()).length, packs: (await inner.list({ investigationId: investigation.id, limit: 10 })).packs.length });
  return { rig, record, at, investigation, exportOf, capture, writes, write, events, kept };
}

describe('a file being made while the record of the rules changes', () => {
  const nothing = { ready: 0, files: 0, packs: 0 };

  it.each([
    ['a view export', VIEW_EXPORT],
    ['a table export', TABLE_EXPORT],
    ['a picture export', { ...VIEW_EXPORT, format: 'png' }],
  ])('refuses %s whose record changes after its last read, keeps and writes nothing, and makes it once the record is put back', async (_name, body) => {
    const made = await filesRig();
    const key = made.rig.newKey();
    made.at.action = LAST_READ_ACTION;

    const refused = await made.exportOf(body, key);
    expect(refused.statusCode, refused.body).toBe(503);
    expect(refused.json()).toMatchObject(UNREACHABLE);
    expect(made.writes).not.toHaveBeenCalled();
    expect(made.rig.store.exports.rows).toEqual([]);
    expect(made.events().map((event) => event.action)).not.toContain('export.create');
    expect(deniedIn(made.events())).toEqual([]);

    made.at.action = undefined;
    made.record.restore();
    expect((await made.exportOf(body, key)).statusCode).toBe(201);
    await made.rig.stop();
  });

  it.each([
    ['a view export', VIEW_EXPORT],
    ['a table export', TABLE_EXPORT],
  ])('refuses %s whose record changes while its file is written, and keeps neither the file nor a ready export', async (_name, body) => {
    const made = await filesRig();
    const key = made.rig.newKey();
    made.writes.mockImplementationOnce((id, bytes) => {
      made.record.differ();
      return made.write(id, bytes);
    });

    const refused = await made.exportOf(body, key);
    expect(refused.statusCode, refused.body).toBe(503);
    expect(refused.json()).toMatchObject(UNREACHABLE);
    expect(made.writes).toHaveBeenCalledOnce();
    expect(await made.kept()).toEqual(nothing);
    expect(made.events().map((event) => event.action)).not.toContain('export.create');
    expect(deniedIn(made.events())).toEqual([]);

    made.record.restore();
    expect((await made.exportOf(body, key)).statusCode).toBe(201);
    await made.rig.stop();
  });

  it.each([
    ['after its reads, while it is signed', 'signing'],
    ['while it is handed to the store', 'storing'],
  ] as const)('refuses an evidence pack whose record changes %s, stores no pack, and captures it once the record is put back', async (_name, when) => {
    const made = await filesRig();
    const key = made.rig.newKey();
    made.at[when] = true;

    const refused = await made.capture(key);
    expect(refused.statusCode, refused.body).toBe(503);
    expect(refused.json()).toMatchObject(UNREACHABLE);
    expect(await made.kept()).toEqual(nothing);
    expect(made.events().map((event) => event.action)).not.toContain('evidence.pack.create');
    expect(deniedIn(made.events())).toEqual([]);

    made.at[when] = false;
    made.record.restore();
    expect((await made.capture(key)).statusCode).toBe(201);
    expect(await made.kept()).toMatchObject({ packs: 1 });
    await made.rig.stop();
  });
});

describe('a file being made while the person stops being allowed the source', () => {
  it('stores no evidence pack when the person may no longer read the source after its reads', async () => {
    const decisions = endingPolicy();
    const made = await filesRig(decisions.policy);
    made.at.onSigning = decisions.end;

    const refused = await made.capture();
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED' } });
    expect(await made.kept()).toEqual({ ready: 0, files: 0, packs: 0 });
    expect(made.events().filter((event) => event.action === 'evidence.pack.create')).toMatchObject([{ result: 'denied', detail: { evidencePackAccess: { cause: 'grant' } } }]);
    await made.rig.stop();
  });
});

describe('a file handed over before a rule was added', () => {
  it('is refused at its next download by the process started with the rule, an evidence pack too', async () => {
    const appStore = memoryAppStore();
    const packs = createStubEvidencePackStore();
    const sink = { record: async () => undefined };
    const current = () => ({ ready: true as const, store: packs, signer: testSigner });
    const deps = { current, durable: () => sink, logger: () => undefined };
    /** One start of the application over the one database, with the rule its file holds. */
    const startedWith = (hiddenTypes?: { investigator: { entities: string[] } }) =>
      startExportRig({
        store: appStore,
        ...(hiddenTypes === undefined ? { shippedPolicy: true } : { hiddenTypes }),
        previewOn: true,
        principal: () => ({ role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] }),
        extension: { name: 'evidence', routeGroups: [{ routes: [createCaptureRoute({ current, audit: () => sink }), createPackReadRoute(deps), createPackDownloadRoute(deps)] }] },
      });

    const before = await startedWith();
    const investigation = await before.open();
    const made = await before.create(investigation.id, VIEW_EXPORT);
    const captured = await before.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { 'content-type': 'application/json', 'idempotency-key': before.newKey() }, payload: { entities: [entity], edges: [] } });
    const exportId = made.json<{ id: string }>().id;
    const packUrl = `/v1/evidence-packs/${captured.json<{ packId: string }>().packId}`;
    expect((await before.download(exportId)).statusCode).toBe(200);
    expect((await before.app.inject({ url: `${packUrl}/download` })).statusCode).toBe(200);
    await before.stop();

    const unchanged = await startedWith();
    expect((await unchanged.app.inject({ url: `${packUrl}/download` })).statusCode).toBe(200);
    await unchanged.stop();

    const after = await startedWith({ investigator: { entities: ['gadget'] } });
    const download = await after.download(exportId);
    expect(download.statusCode, download.body).toBe(403);
    expect(download.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
    for (const url of [packUrl, `${packUrl}/download`]) {
      const pack = await after.app.inject({ url });
      expect(pack.statusCode, pack.body).toBe(403);
      expect(pack.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'pack-access-changed' } } });
    }
    await after.stop();
  });
});

/** A count kept on the node of what it was made from, which the mapping declares as its degree over that relationship type. */
const KEPT_DEGREE = { degree: [{ type: 'MADE_FROM', direction: 'out', property: 'madeCount' }], filterable: ['madeCount'] };
const COUNT = '4182';

describe('a file holding a degree figure, made before a rule hid what the figure counts', () => {
  /** Makes a JSON view export and an evidence pack with no rule, then gives every way of asking the next start for them again. */
  async function handedOver(second: ExportRigOptions, next: ExportRigOptions) {
    const appStore = memoryAppStore();
    const packs = createStubEvidencePackStore();
    const sink = { record: async () => undefined };
    const current = () => ({ ready: true as const, store: packs, signer: testSigner });
    const deps = { current, durable: () => sink, logger: () => undefined };
    const exportDirectory = mkdtempSync(join(tmpdir(), 'nbx-kept-figure-'));
    const startedWith = (rules: ExportRigOptions) =>
      startExportRig({
        store: appStore,
        exportDirectory,
        widgetMapping: KEPT_DEGREE,
        widgetProps: () => ({ madeCount: Number(COUNT) }),
        previewOn: true,
        principal: () => ({ role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] }),
        extension: { name: 'evidence', routeGroups: [{ routes: [createCaptureRoute({ current, audit: () => sink }), createPackReadRoute(deps), createPackDownloadRoute(deps)] }] },
        ...second,
        ...rules,
      });
    const before = await startedWith({ shippedPolicy: true });
    const investigation = await before.open();
    const keys = { export: before.newKey(), pack: before.newKey() };
    const captureOn = (rig: ExportRig) => rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { 'content-type': 'application/json', 'idempotency-key': keys.pack }, payload: { entities: [entity], edges: [] } });
    const made = await before.create(investigation.id, VIEW_EXPORT, keys.export);
    const captured = await captureOn(before);
    const exportId = made.json<{ id: string }>().id;
    const packUrl = `/v1/evidence-packs/${captured.json<{ packId: string }>().packId}`;
    expect((await before.download(exportId)).body).toContain(COUNT);
    expect((await before.app.inject({ url: `${packUrl}/download` })).body).toContain(COUNT);
    await before.stop();

    const after = await startedWith(next);
    const answers = {
      exportState: await after.get(exportId),
      exportReplay: await after.create(investigation.id, VIEW_EXPORT, keys.export),
      packDetails: await after.app.inject({ url: packUrl }),
      packReplay: await captureOn(after),
      packDownload: await after.app.inject({ url: `${packUrl}/download` }),
      exportDownload: await after.download(exportId),
      exportReplayAfterDownload: await after.create(investigation.id, VIEW_EXPORT, keys.export),
    };
    await after.stop();
    rmSync(exportDirectory, { recursive: true, force: true });
    return answers;
  }

  it('gives neither the file nor the figure on any way back to them, under the rule recorded for the source', async () => {
    const answers = await handedOver({}, { hiddenTypes: { investigator: { relationships: ['MADE_FROM'] } }, recordedRules: true });
    // a trace id is random hex and can hold the digits by chance: its value alone is left out of what is searched
    for (const [name, answer] of Object.entries(answers)) expect(answer.body.replace(/("traceId":")tr-[0-9a-f-]{36}(")/g, '$1$2'), name).not.toContain(COUNT);
    expect(Object.fromEntries(Object.entries(answers).map(([name, answer]) => [name, [answer.statusCode, answer.json<{ error?: { code: string; details?: { reason?: string } } }>().error?.details?.reason ?? answer.json<{ error?: { code: string } }>().error?.code]]))).toEqual({
      exportState: [403, 'access-changed'],
      exportReplay: [409, 'CONFLICT'],
      packDetails: [403, 'pack-access-changed'],
      packReplay: [409, 'CONFLICT'],
      packDownload: [403, 'pack-access-changed'],
      exportDownload: [403, 'access-changed'],
      exportReplayAfterDownload: [409, 'CONFLICT'],
    });
  });

  it('refuses nothing when the rule added is on another source', async () => {
    const onSecond = createRolePolicy({ typeRestrictionsOf: (sourceId) => (sourceId === 'second' ? { entityTypes: [], relationshipTypes: ['MADE_FROM'] } : undefined) });
    const declaredTypesOf = declaredTypesIn(exportMapping({ widgetMapping: KEPT_DEGREE, secondSource: true }), TEST_REFERENCE_KEYS.ruleVersion);
    const answers = await handedOver({ secondSource: true }, { policy: onSecond, declaredTypesOf });
    expect(answers.exportDownload.body).toContain(COUNT);
    expect(answers.packDownload.body).toContain(COUNT);
    expect(Object.fromEntries(Object.entries(answers).map(([name, answer]) => [name, answer.statusCode]))).toEqual({ exportState: 200, exportReplay: 201, packDetails: 200, packReplay: 201, packDownload: 200, exportDownload: 200, exportReplayAfterDownload: 201 });
  });
});

const ROUTED = '{"route":"ask","intent":"widgetById","entities":{"id":"W-1"}}';
const DONE = '{"done":true}';
/** A sentence only the answer of a turn holds. */
const SENTENCE = 'Widget W-1 is listed.';
const ANSWER = JSON.stringify({ sentences: [{ text: SENTENCE, cites: ['r1'] }] });
const INTENTS = { widgetById: { parameters: ['id'], template: 'entity', settings: { ref: { entityType: 'widget', stableId: '$id' } } } };

/** The real application with the assistant on, over a model stand-in that runs `onCall` with the number of each call before it replies. */
async function turnRig(onCall: (call: number) => void, policy: ExportRigOptions['policy'] = createRolePolicy({ typeRestrictionsOf: () => undefined })) {
  const record = changingRecord();
  const script = createAgentScript();
  const replies = [ROUTED, DONE, ANSWER];
  let next = 0;
  const bodies: string[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      bodies.push(body);
      onCall(bodies.length);
      const content = script.content(body, () => replies[Math.min(next++, replies.length - 1)] ?? DONE);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ id: `msg_${bodies.length}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content, stop_reason: content.some((block) => block['type'] === 'tool_use') ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const extension = createEnterpriseExtension({ checks: createInlineCheckRunner(), modelBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, assistantRunStore: () => createMemoryAssistantRunStore(), assistantThreadStore: () => createMemoryAssistantThreadStore(), assistantPendingStore: () => createMemoryAssistantPendingStore() });
  expect(await extension.configure?.({}, { NEBURYX_ASK_API_KEY: 'a-test-key', NEBURYX_ASSISTANT_TYPOLOGY_FILE: typologyFile(), NEBURYX_ASSISTANT_MAX_STEPS: '1', NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo'], INTENTS) }, { sourceIds: ['demo'], features: { ask: false, summary: false, assistant: true } })).toEqual({ ok: true });
  const events: AuditEvent[] = [];
  const sink = { record: async (event: AuditEvent) => void events.push(event) };
  extension.attachAudit?.(sink);
  extension.attachDurableAudit?.(sink);
  const reads: ExecuteCall[] = [];
  let investigationId = '';
  const rig = await startExportRig({
    extension,
    previewOn: true,
    directAudit: true,
    policy,
    declaredTypesOf: declaredTypesIn(exportMapping(), TEST_REFERENCE_KEYS.ruleVersion, record.read),
    principal: () => ({ role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] }),
    fileQueries: fileQueryDepsOf(() => extension.askFolder()),
    answer: (call) => void (investigationId !== '' && reads.push(call)),
  });
  investigationId = (await rig.open()).id;
  const post = (headers: Record<string, string> = {}) => rig.app.inject({ method: 'POST', url: '/v1/assistant/turns', headers, payload: { sourceId: 'demo', investigationId, message: 'Show W-1', viewElementKeys: [] } });
  const stop = async (): Promise<void> => {
    await rig.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return { record, rig, post, bodies, reads, events, stop };
}

/** The kind of failure the closing event of the turn records. */
const failureOf = (events: readonly AuditEvent[]) => events.flatMap((event) => (event.action === 'assistant.turn.closed' && event.detail !== undefined && 'turn' in event.detail ? [event.detail.turn?.failureKind] : []));

const linesOf = (body: string) => body.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as { event: string; phase?: string; code?: string; details?: unknown });
const STREAMED = { accept: EXTENSION_STREAM_MEDIA_TYPE };

describe('a turn of the assistant while the record of the rules changes', () => {
  const changingAt = async (at: number) => {
    let change: () => void = () => undefined;
    const turn = await turnRig((call) => void (call === at && change()));
    change = turn.record.differ;
    return turn;
  };

  it('answers the turn while the record is unchanged', async () => {
    const turn = await changingAt(0);
    const answer = await turn.post(STREAMED);
    expect(linesOf(answer.body).at(-1)).toMatchObject({ event: 'answer' });
    expect(answer.body).toContain(SENTENCE);
    await turn.stop();
  });

  it.each([
    ['while its message is routed', 1],
    ['while the model chooses its read', 2],
    ['while the model writes the answer', 3],
  ] as const)('ends a streamed turn as a source that cannot be reached when the record changes %s, and releases nothing more', async (_name, at) => {
    const turn = await changingAt(at);
    const answer = await turn.post(STREAMED);

    const lines = answer.headers['content-type'] === EXTENSION_STREAM_MEDIA_TYPE ? linesOf(answer.body) : [];
    if (lines.length === 0) {
      expect(answer.statusCode, answer.body).toBe(503);
      expect(answer.json()).toMatchObject({ error: { code: 'SOURCE_UNAVAILABLE', details: { reason: 'unreachable' } } });
    } else expect(lines.at(-1)).toMatchObject({ event: 'error', code: 'SOURCE_UNAVAILABLE', details: { reason: 'unreachable' } });
    expect(lines.map((line) => line.event)).not.toContain('answer');
    expect(answer.body).not.toContain(SENTENCE);
    if (at < 3) expect(lines.map((line) => line.phase)).not.toContain('reading');
    expect(failureOf(turn.events)).toEqual(['source-unavailable']);
    expect(deniedIn([...turn.events, ...turn.rig.events])).toEqual([]);
    await turn.stop();
  });

  it.each([
    ['while its message is routed', 1],
    ['while the model writes the answer', 3],
  ] as const)('answers a turn that is not streamed the same way when the record changes %s', async (_name, at) => {
    const turn = await changingAt(at);
    const answer = await turn.post();
    expect(answer.statusCode, answer.body).toBe(503);
    expect(answer.json()).toMatchObject({ error: { code: 'SOURCE_UNAVAILABLE', details: { reason: 'unreachable' } } });
    expect(answer.body).not.toContain(SENTENCE);
    expect(failureOf(turn.events)).toEqual(['source-unavailable']);
    await turn.stop();
  });

  it('makes no read of the source after the record has changed', async () => {
    const turn = await changingAt(1);
    await turn.post(STREAMED);
    expect(turn.reads).toEqual([]);
    await turn.stop();
  });
});

describe('a turn of the assistant while the person stops being allowed the source', () => {
  // the check of the turn refuses such a person as Ask does, with the answer of a source that is not there
  const endingAt = async (at: number) => {
    const decisions = endingPolicy();
    return turnRig((call) => void (call === at && decisions.end()), decisions.policy);
  };

  it.each([
    ['while its message is routed', 1],
    ['while the model chooses its read', 2],
    ['while the model writes the answer', 3],
  ] as const)('refuses a streamed turn when the grant ends %s, and sends no later part and no answer', async (_name, at) => {
    const turn = await endingAt(at);
    const answer = await turn.post(STREAMED);

    const lines = answer.headers['content-type'] === EXTENSION_STREAM_MEDIA_TYPE ? linesOf(answer.body) : [];
    if (lines.length === 0) {
      expect(answer.statusCode, answer.body).toBe(404);
      expect(answer.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    } else expect(lines.at(-1)).toMatchObject({ event: 'error', code: 'NOT_FOUND' });
    expect(lines.map((line) => line.event)).not.toContain('answer');
    expect(answer.body).not.toContain(SENTENCE);
    if (at < 3) expect(lines.map((line) => line.phase)).not.toContain('reading');
    await turn.stop();
  });

  it('gives no answer of a turn that is not streamed when the grant ends while the model writes it', async () => {
    const turn = await endingAt(3);
    const answer = await turn.post();
    expect(answer.statusCode, answer.body).toBe(404);
    expect(answer.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect(answer.body).not.toContain(SENTENCE);
    await turn.stop();
  });
});

/** The real application with the case summary on; the record of the rules changes as the durable event of `at.action` is written. */
async function summaryRig(policy: DeliveryRigOptions['policy'] = createRolePolicy({ typeRestrictionsOf: () => undefined }), onDurable?: (action: string) => void) {
  const record = changingRecord();
  const at: { action?: string } = {};
  const closings: AuditEvent[] = [];
  const rig = await startDeliveryRig(
    { sink: { record: async (event) => void (onDurable?.(event.action), event.action === at.action && record.differ()) } },
    {
      policy,
      declaredTypesOf: declaredTypesIn(exportMapping(), TEST_REFERENCE_KEYS.ruleVersion, record.read),
      principals: { resolve: () => Promise.resolve({ ...LOCAL_PRINCIPAL, id: LOCAL_IDENTITY.principal.id, role: 'investigator' as const, grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] }) },
      queued: { record: async (event) => void (event.detail !== undefined && 'summary' in event.detail && closings.push(event)) },
    },
  );
  return { rig, record, at, closings };
}

describe('a case summary while the record of the rules changes', () => {
  const MODEL_CALL = 'ai.case-summary';
  const uncited = JSON.stringify({ sentences: [{ text: 'Three widgets are listed.', cites: ['n9'] }] });

  it.each([
    ['a summary', SUMMARY, 'ok'],
    ['a draft with no sentence that holds, which still shows what was sent', uncited, 'unsupported'],
  ])('releases nothing of %s when the record changes while the model drafts it, and closes the click as failed', async (_name, reply, drafted) => {
    const { rig, record, at, closings } = await summaryRig();
    rig.stub.script(reply);
    at.action = MODEL_CALL;
    const key = 'summary-key-0000000000000001';

    const refused = await rig.summary(key);
    expect(rig.stub.bodies.length).toBeGreaterThan(0);
    expect(refused.statusCode, refused.body).toBe(503);
    expect(refused.json()).toMatchObject(UNREACHABLE);
    expect(refused.body).not.toContain('W-1');
    expect(closings.map((event) => event.result)).toEqual(['failed']);
    // the masking of a person without the sensitive-properties grant is recorded as denied, whatever the rules
    expect(deniedIn([...closings, ...rig.events]).map((event) => event.action).filter((action) => action !== 'sensitive.access')).toEqual([]);

    at.action = undefined;
    record.restore();
    rig.stub.script(reply);
    const again = await rig.summary(key);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json()).toMatchObject({ status: drafted });
    await rig.stop();
  });

  it('gives nothing of a summary to a person who may no longer read the source once it is drafted', async () => {
    const decisions = endingPolicy();
    const { rig, closings } = await summaryRig(decisions.policy, (action) => void (action === MODEL_CALL && decisions.end()));
    rig.stub.script(SUMMARY);

    const refused = await rig.summary();
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED' } });
    expect(refused.body).not.toContain('W-1');
    // a lost access is a refusal of the person, not a fault of the drafting
    expect(closings.map((event) => event.result)).toEqual(['refused']);
    await rig.stop();
  });

  it('does not repeat a drafted summary under its key once the record has changed', async () => {
    const { rig, record } = await summaryRig();
    rig.stub.script(SUMMARY);
    const key = 'summary-key-0000000000000002';
    expect((await rig.summary(key)).json()).toMatchObject({ status: 'ok' });

    record.differ();
    const repeated = await rig.summary(key);
    expect(repeated.statusCode, repeated.body).toBe(503);
    expect(repeated.json()).toMatchObject(UNREACHABLE);
    await rig.stop();
  });
});

const HEAVY_MESSAGE = 'Show W-1 and the widgets that share a gadget with it';
/** An answer that names no property of an element, so masking takes nothing from it. */
const PLAIN_ANSWER = JSON.stringify({ sentences: [{ text: 'Widget W-1 is listed.', cites: ['r1'] }] });

/** The application with the assistant, the summary and the notes, whose shared-gadget read stops and asks; its record goes wrong when a test says so. */
async function decidingRig() {
  const record = changingRecord();
  const events: AuditEvent[] = [];
  const sink = { record: async (event: AuditEvent) => void events.push(event) };
  const rig = await startDeliveryRig(
    { sink },
    {
      policy: createRolePolicy({ typeRestrictionsOf: () => undefined }),
      declaredTypesOf: declaredTypesIn(exportMapping(), TEST_REFERENCE_KEYS.ruleVersion, record.read),
      principals: { resolve: () => Promise.resolve({ ...LOCAL_PRINCIPAL, id: LOCAL_IDENTITY.principal.id, role: 'investigator' as const, grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] }) },
      queued: sink,
    },
  );
  const all = () => [...events, ...rig.events];
  // the masking of a person without the sensitive-properties grant is recorded as denied, whatever the rules
  const refusals = () => all().filter((event) => (event.result === 'denied' || event.result === 'refused') && event.action !== 'sensitive.access').map((event) => `${event.action}:${event.result}`);
  return { record, rig, all, refusals };
}

describe('the API description of the work of the server that the record refuses, as the cases of this file show it', () => {
  it.each([
    'POST /v1/agent/investigations/{id}/runs',
    'GET /v1/agent/investigations/{id}/runs/{runId}',
    'GET /v1/agent/investigations/{id}/runs/{runId}/result',
    'GET /v1/agent/investigations/{id}/runs/{runId}/continuation',
    'POST /v1/agent/investigations/{id}/runs/{runId}/continuation',
    'POST /v1/assistant/turns',
    'GET /v1/assistant/investigations/{id}/thread',
    'POST /v1/summary',
    'POST /v1/investigations/{id}/draft/ai-notes',
    'POST /v1/investigations/{id}/evidence-packs',
    'GET /v1/evidence-packs/{id}',
    'GET /v1/evidence-packs/{id}/download',
  ])('names both refusals for %s', (route) => {
    expect(documentsRulesRefusal(route)).toEqual([true, true]);
  });

  it('names for the list of threads the record that cannot be read', () => {
    expect(documentsRulesRefusal('GET /v1/assistant/threads')).toEqual([false, true]);
  });
});

describe.each(['fail', 'differ'] as const)('a request while one read of the record of the rules goes wrong (%s)', (how) => {
  const refused = (answer: { statusCode: number; body: string; json: () => unknown }, nth: number) => {
    expect(answer.statusCode, `read ${nth}: ${answer.body}`).toBe(DISTURBED[how].status);
    expect(answer.json()).toMatchObject({ error: { code: DISTURBED[how].code } });
  };
  /** For a route that names no type of the source: the read behind the catalog of names goes wrong with nothing to tell, and that request is answered as any other. No other read may. */
  const refusedButForTheCatalog = () => {
    let unnoticed = 0;
    return (answer: { statusCode: number; body: string; json: () => unknown }, nth: number) => {
      if (answer.statusCode === 200 && (unnoticed += 1) === 1) return;
      refused(answer, nth);
    };
  };

  it('refuses a decision on a waiting confirmation as that failure, never as an invalid plan, and leaves the confirmation to be decided again', async () => {
    const { record, rig, all, refusals } = await decidingRig();
    rig.stub.script(ROUTE_TO_W1, '{"tool":"sharedGadget","values":{"id":"W-1"}}', DELIVERY_DONE, PLAIN_ANSWER);
    const waiting = (await rig.turn(HEAVY_MESSAGE)).json<{ status: string; pendingId: string; plan: string }>();
    expect(waiting.status).toBe('confirmation');
    const confirm = () => {
      rig.stub.restartLoop();
      rig.stub.script(DELIVERY_DONE, PLAIN_ANSWER);
      return rig.turn(HEAVY_MESSAGE, { confirmation: { pendingId: waiting.pendingId, plan: waiting.plan, decision: 'confirm' } });
    };

    const confirmed = await disturbingEachRead(record, how, confirm, refused);
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(confirmed.json()).toMatchObject({ status: 'answered' });
    expect(refusals()).toEqual([]);
    // the audit says of a confirmation it had claimed that it waits again
    expect(all().filter((event) => event.action === 'assistant.confirmation').map((event) => (event.detail as { turn: { cause: string } }).turn.cause)).toContain('restored');
    await rig.stop();
  }, 60_000);

  it('refuses the thread of an investigation and the list of threads as that failure', async () => {
    const { record, rig, refusals } = await decidingRig();
    rig.stub.script(ROUTE_TO_W1, DELIVERY_DONE, PLAIN_ANSWER);
    expect((await rig.turn('Show W-1')).json()).toMatchObject({ status: 'answered' });
    // a list over several sources keeps the rows of a source whose rules differ, so only a record that cannot be read refuses it
    for (const url of [`/v1/assistant/investigations/${rig.investigationId}/thread`, ...(how === 'fail' ? ['/v1/assistant/threads'] : [])]) {
      const shown = await disturbingEachRead(record, how, () => rig.get(url), refusedButForTheCatalog());
      expect(shown.statusCode, shown.body).toBe(200);
      expect(shown.body).toContain('Show W-1');
    }
    expect(refusals()).toEqual([]);
    await rig.stop();
  });

  it('refuses a case summary and a copy of it to the notes as that failure, records no denial and takes both again', async () => {
    const { record, rig, refusals } = await decidingRig();
    const summarise = () => {
      rig.stub.script(SUMMARY);
      return rig.summary('summary-key-0000000000000003');
    };
    const drafted = await disturbingEachRead(record, how, summarise, refused);
    expect(drafted.json()).toMatchObject({ status: 'ok' });
    const { summaryToken } = drafted.json<{ summaryToken: string }>();

    const copied = await disturbingEachRead(record, how, () => rig.copy(summaryToken, 1), refusedButForTheCatalog());
    expect(copied.statusCode, copied.body).toBe(200);
    // the request whose catalog read went unnoticed made the copy
    expect(copied.json()).toMatchObject({ alreadyCopied: true });
    expect(refusals()).toEqual([]);
    await rig.stop();
  }, 60_000);

  it('refuses the read and the download of an evidence pack as that failure and records no refusal of the person', async () => {
    const made = await filesRig();
    const captured = await made.capture();
    const url = `/v1/evidence-packs/${captured.json<{ packId: string }>().packId}`;
    const before = made.events().length;
    for (const each of [url, `${url}/download`]) {
      const answered = await disturbingEachRead(made.record, how, () => made.rig.app.inject({ url: each }), refusedButForTheCatalog());
      expect(answered.statusCode, answered.body).toBe(200);
    }
    expect(made.events().slice(before).filter((event) => event.result !== 'success' && event.result !== 'failed')).toEqual([]);
    await made.rig.stop();
  });
});
