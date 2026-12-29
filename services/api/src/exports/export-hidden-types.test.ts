import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCaptureRoute, readPack } from '@neburyx/ee-evidence';
import { createRolePolicy } from '@neburyx/ee-policy';
import { createStubEvidencePackStore, testSigner } from '@neburyx/ee-evidence/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createSourceAccess } from '../investigations/source-access.js';
import { createReadRefsService } from '../graph/read-refs-service.js';
import { createCaptureReader, sourceDatabaseOf } from '../graph/capture-reader.js';
import { sourceIdentityOf } from '../registry/identity-hash.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal, Seams } from '../seams/seams.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { createExportResponseSchema, errorDetailsSchema, errorResponseSchema, evidencePackCreatedSchema, investigationResponseSchema, type DegreePreview } from '@neburyx/contracts';
import { derivedRef, el, endIdsOf, exportWebRoot, linkRef, SAME_GADGET_RULE, sameGadgetChain, startExportRig } from '../testing/export-rig.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { restrictingPolicy, type Hidden, ruleDigestForTest } from '../testing/hidden-types-fixtures.js';
import { principalFixture } from '../testing/principal-fixture.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import type { ReadLog } from '../gate/read-log.js';
import { createShownReader } from './shown-reader.js';
import { createElementsReader } from '../graph/elements-reader.js';
import { createCoverageService } from '../graph/coverage-service.js';
import type { DegreeCache } from '../graph/degree-cache.js';
import { NO_DEGREE_VERDICTS } from '../source-test/usability.js';
import type { SourceAccess } from '../investigations/source-access.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const declaredTypesOf = () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set(['MADE_FROM']), ruleDigestOf: ruleDigestForTest });

const rigFor = (person: string, hidden: Hidden) => startExportRig({ policy: restrictingPolicy({ [person]: hidden }), declaredTypesOf, links: ['L-1'] });

const unknownLink = { sourceId: 'demo', type: 'UNHEARD_OF', from: 'widget', to: 'gadget', stableId: 'L-1' };

const HIDDEN_VIEW = { entities: [el('widget', 'W-1'), el('gadget', 'GT-1')], edges: [linkRef('L-1')] };
const UNDECLARED_VIEW = { entities: [el('widget', 'W-1'), el('unheard-of', 'GT-1')], edges: [unknownLink] };

const VISIBLE_VIEW = { entities: [el('widget', 'W-1')], edges: [] };

/** An exported file as text with its times left out; of a CSV export, every file it holds. */
function textOf(format: 'json' | 'csv', bytes: Buffer): string {
  let text = bytes.toString('utf8');
  if (format === 'csv') {
    const folder = mkdtempSync(join(tmpdir(), 'nbx-hidden-zip-'));
    writeFileSync(join(folder, 'x.zip'), bytes);
    text = execFileSync('unzip', ['-p', join(folder, 'x.zip')], { encoding: 'utf8' });
    rmSync(folder, { recursive: true, force: true });
  }
  // a CSV file writes its time in words and the JSON one as a timestamp
  return text.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?|\d{1,2} \w{3} \d{4}, [\d:]{8} UTC/g, 'TIME');
}

/** What one view export answers, the file it leaves and what it records, without its ID and times, with the statements it ran. */
async function viewAnswer(format: 'json' | 'csv' | 'png', elements: Readonly<Record<string, unknown>>) {
  const rig = await rigFor(LOCAL_IDENTITY.principal.id, { entityTypes: ['gadget'] });
  const investigation = await rig.open();
  const before = rig.executor.calls.length;
  const response = await rig.create(investigation.id, { kind: 'view', format, ...elements });
  const statements = rig.executor.calls.slice(before).map((call) => call.cypher).join('\n');
  const events = rig.events.filter((event) => event.action === 'export.create').map((event) => [event.result, event.detail?.export]);
  let file: string | undefined;
  let refusal: { readonly code: unknown; readonly details?: unknown } | undefined;
  if (response.statusCode >= 400) {
    const { code, details } = errorResponseSchema.parse(response.json()).error;
    refusal = { code, details };
  } else if (format !== 'png') {
    const created = createExportResponseSchema.parse(response.json());
    if (!('id' in created)) throw new Error('the export left no file');
    file = textOf(format, (await rig.download(created.id)).rawPayload);
  }
  await rig.stop();
  return { status: response.statusCode, refusal, file, events, statements };
}

/** The answers and audit events of one table request, without what differs between any two requests. */
async function tableAnswer(body: Readonly<Record<string, unknown>>) {
  const rig = await rigFor(LOCAL_IDENTITY.principal.id, { entityTypes: ['gadget'] });
  const investigation = await rig.open();
  const before = rig.executor.calls.length;
  const response = await rig.create(investigation.id, { kind: 'table-csv', format: 'csv', ...body });
  const { error } = errorResponseSchema.parse(response.json());
  const { code } = error;
  const reason = errorDetailsSchema.optional().parse(error.details)?.reason;
  const events = rig.events.filter((event) => event.action === 'export.create').map((event) => [event.result, event.detail?.export?.refusal]);
  const statements = rig.executor.calls.slice(before).map((call) => call.cypher).join('\n');
  await rig.stop();
  return { answer: { status: response.statusCode, code, reason, events }, statements };
}

describe('exports of a person a type is hidden from', () => {
  it.each([
    ['a row of a hidden type', { tab: 'entities', columns: ['entity'], rows: [el('gadget', 'GT-1')] }, { tab: 'entities', columns: ['entity'], rows: [el('unheard-of', 'GT-1')] }],
    ['a relationship to a hidden type', { tab: 'relationships', columns: ['type'], rows: [linkRef('L-1')] }, { tab: 'relationships', columns: ['type'], rows: [unknownLink] }],
    ['a supporting reference to a hidden type', { tab: 'entities', columns: ['entity', 'lastObserved'], rows: [el('widget', 'W-1')], supporting: { edges: [linkRef('L-1')], aggregates: [], loaded: [] } }, { tab: 'entities', columns: ['entity', 'lastObserved'], rows: [el('widget', 'W-1')], supporting: { edges: [unknownLink], aggregates: [], loaded: [] } }],
  ])('answers %s as it answers one the source never declared, and asks nothing about it', async (_name, hidden, undeclared) => {
    const [restricted, never] = [await tableAnswer(hidden), await tableAnswer(undeclared)];
    expect(restricted.answer).toEqual(never.answer);
    expect(restricted.answer.status).toBe(400);
    expect(restricted.statements).not.toMatch(/MADE_FROM|:`Gadget`\)/);
  });

  it.each(['json', 'csv'] as const)('leaves a hidden reference out of a %s export of a view with no count, as an undeclared one', async (format) => {
    const [restricted, never, visible] = [await viewAnswer(format, HIDDEN_VIEW), await viewAnswer(format, UNDECLARED_VIEW), await viewAnswer(format, VISIBLE_VIEW)];
    expect([restricted.status, never.status, visible.status]).toEqual([201, 201, 201]);
    expect(restricted.file).toContain('Ana Silva');
    expect(restricted.file).toBe(never.file);
    expect(restricted.file).toBe(visible.file);
    expect(restricted.events).toEqual(never.events);
    expect(restricted.statements).not.toMatch(/MADE_FROM|:`Gadget`\)/);
  });

  it('refuses a picture of a view with a hidden reference whole, as one with an undeclared reference', async () => {
    const [restricted, never] = [await viewAnswer('png', HIDDEN_VIEW), await viewAnswer('png', UNDECLARED_VIEW)];
    expect([restricted.status, restricted.refusal]).toEqual([400, { code: 'INVALID_REQUEST', details: { reason: 'export-view-changed' } }]);
    expect({ refusal: restricted.refusal, events: restricted.events }).toEqual({ refusal: never.refusal, events: never.events });
    expect(restricted.statements).not.toMatch(/MADE_FROM|:`Gadget`\)/);
  });

  it('refuses a column of a property only a hidden type has as one no type has', async () => {
    const table = (column: string, other: string) => ({ tab: 'entities', columns: ['entity', column], rows: [el('widget', 'W-1'), el(other, 'GT-1')] });
    const unrestricted = await rigFor(LOCAL_IDENTITY.principal.id, {});
    const investigation = await unrestricted.open();
    const made = await unrestricted.create(investigation.id, { kind: 'table-csv', format: 'csv', ...table('property:gadgetId', 'gadget') });
    expect(made.statusCode, made.body).toBe(201);
    await unrestricted.stop();
    const [hidden, unheard] = [await tableAnswer(table('property:gadgetId', 'gadget')), await tableAnswer(table('property:unheardOf', 'unheard-of'))];
    expect(hidden.answer).toEqual(unheard.answer);
    // refused for the column, before any row is looked at, so nothing is read
    expect([hidden.answer.status, hidden.answer.reason, hidden.statements]).toEqual([400, undefined, '']);
  });

  it('answers an evidence capture of a hidden type as one of a type the source never declared', async () => {
    const rig = await rigFor(principalFixture.id, { entityTypes: ['gadget'] });
    const policy = restrictingPolicy({ [principalFixture.id]: { entityTypes: ['gadget'] } });
    const logger = { warn: () => undefined };
    const access = createSourceAccess({ durableAudit: communitySeams().audit, mapping: rig.mapping, seams: { policy, audit: communitySeams().audit }, declaredTypesOf, logger });
    const readRefs = createReadRefsService({ gate: rig.gate, access, audit: { record: () => Promise.resolve() }, logger });
    const coverage = { coverage: () => Promise.resolve({ notRetrieved: { value: 0, quality: 'exact' as const, scope: 'coverage' }, uncounted: 0 }) };
    const { id } = await rig.open();
    const stored = investigationResponseSchema.parse((await rig.app.inject({ method: 'GET', url: `/v1/investigations/${id}` })).json());
    const capture = createCaptureReader({ shownReader: createShownReader({ access, readRefs, coverage }), investigations: { stored: () => Promise.resolve(stored) }, access, databaseOf: sourceDatabaseOf(rig.mapping.sources), clock: Date.now, sourceIdentityHash: sourceIdentityOf(rig.mapping.sources), principal: principalFixture, traceId: 't', signal: new AbortController().signal });
    const answered = (elements: typeof HIDDEN_VIEW) => capture({ investigationId: id, sourceId: 'demo', mask: false }, { ...elements, aggregates: [], derived: [] }).then(() => 'captured', (error: unknown) => (error as { code?: string }).code);
    expect([await answered(HIDDEN_VIEW), await answered(UNDECLARED_VIEW)]).toEqual(['INVALID_REQUEST', 'INVALID_REQUEST']);
    await rig.stop();
  });

  it('records in an evidence pack no query that names a hidden type or label', async () => {
    const rig = await rigFor(principalFixture.id, { entityTypes: ['gadget'] });
    const policy = restrictingPolicy({ [principalFixture.id]: { entityTypes: ['gadget'] } });
    const logger = { warn: () => undefined };
    const { gate } = rig;
    const access = createSourceAccess({ durableAudit: communitySeams().audit, mapping: rig.mapping, seams: { policy, audit: communitySeams().audit }, declaredTypesOf, logger });
    const readRefs = createReadRefsService({ gate, access, audit: { record: () => Promise.resolve() }, logger });
    const coverage = { coverage: () => Promise.resolve({ notRetrieved: { value: 0, quality: 'exact' as const, scope: 'coverage' }, uncounted: 0 }) };
    const { id } = await rig.open();
    const stored = investigationResponseSchema.parse((await rig.app.inject({ method: 'GET', url: `/v1/investigations/${id}` })).json());
    const capture = createCaptureReader({ shownReader: createShownReader({ access, readRefs, coverage }), investigations: { stored: () => Promise.resolve(stored) }, access, databaseOf: sourceDatabaseOf(rig.mapping.sources), clock: Date.now, sourceIdentityHash: sourceIdentityOf(rig.mapping.sources), principal: principalFixture, traceId: 't', signal: new AbortController().signal });
    const scope = { investigationId: id, sourceId: 'demo', mask: false };
    for (const elements of [HIDDEN_VIEW, UNDECLARED_VIEW]) {
      await expect(capture(scope, { ...elements, aggregates: [], derived: [] })).rejects.toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'export-view-changed' } });
    }
    const { reads } = await capture(scope, { entities: [el('widget', 'W-1')], edges: [], aggregates: [], derived: [] });
    expect(reads.map((read) => read.templateId)).toEqual(['entity-load-many']);
    expect(JSON.stringify(reads)).not.toMatch(/gadget|MADE_FROM/i);
    await rig.stop();
  });
});

/** A person something is hidden from who holds the rule: the hidden type is one it does not go through. */
const withSecret = () => ({ entityTypes: new Set(['widget', 'gadget', 'secret']), relationshipTypes: new Set(['MADE_FROM']) });
/** The support read gives the pair to `W-2` and no row for the pair to `W-3`, as it does for one with a support the person may not see. */
const leftOutForW3 = (call: ExecuteCall): ExecuteOutcome | undefined => {
  if (call.templateId !== 'derived-edge-support') return undefined;
  const [from = '', to = ''] = endIdsOf(call);
  return { status: 'rows', rows: to === 'W-3' || to === 'W-9' ? [] : [sameGadgetChain(from, to)] };
};
const KEPT = derivedRef('same-gadget', 'W-1', 'W-2');
const LEFT_OUT = derivedRef('same-gadget', 'W-1', 'W-3');
const ENDS = [el('widget', 'W-1'), el('widget', 'W-2'), el('widget', 'W-3')];

/** The type a person is not shown, mapped to a label so that a statement has something to refuse. */
const SECRET = { type: 'secret', label: 'Secret', stable_id: 'secretId' };
const ruledRig = (person: string) => startExportRig({ policy: restrictingPolicy({ [person]: { entityTypes: ['secret'] } }), declaredTypesOf: withSecret, derived: [SAME_GADGET_RULE], entities: [SECRET], answer: leftOutForW3, widgets: ['W-1', 'W-2', 'W-3'], links: ['W-1-GT-1', 'W-2-GT-1'] });

/** Every read of the supports keeps the hidden label off the middle of the chain and off its far end. */
function expectHiddenRefused(calls: readonly ExecuteCall[]): void {
  const statements = calls.filter((call) => call.templateId === 'derived-edge-support').map((call) => call.cypher);
  expect(statements.length).toBeGreaterThan(0);
  for (const statement of statements) expect(statement).toContain('AND NOT m1:`Secret` AND NOT b:`Secret`');
}

describe('exports of a derived reference that its read leaves out', () => {
  it.each(['json', 'csv'] as const)('leave it out of a %s export of a view and keep the other', async (format) => {
    const rig = await ruledRig(LOCAL_IDENTITY.principal.id);
    const investigation = await rig.open();
    const fileOfView = async (derived: readonly unknown[]) => {
      const created = createExportResponseSchema.parse((await rig.create(investigation.id, { kind: 'view', format, entities: ENDS, edges: [], derived })).json());
      if (!('id' in created)) throw new Error('the export left no file');
      return textOf(format, (await rig.download(created.id)).rawPayload);
    };
    const [both, one, neverThere] = [await fileOfView([KEPT, LEFT_OUT]), await fileOfView([KEPT]), await fileOfView([KEPT, derivedRef('same-gadget', 'W-1', 'W-9')])];
    expect(one).toContain('same-gadget');
    // the file is the one without it, and the one of a pair that was never there: no line, count or name of what was left out
    expect(both).toBe(one);
    expect(both).toBe(neverThere);
    expectHiddenRefused(rig.executor.calls);
    await rig.stop();
  });

  it('capture a derived link past the cap as anyone’s capture does, for a person something is hidden from', async () => {
    const pastTheCap = (call: ExecuteCall): ExecuteOutcome | undefined => {
      if (call.templateId !== 'derived-edge-support') return undefined;
      const [from = '', to = ''] = endIdsOf(call);
      return { status: 'rows', rows: Array.from({ length: 26 }, (_unused, index) => sameGadgetChain(from, to, `GT-${index + 1}`)) };
    };
    const captured = async (hidden: Hidden) => {
      const rig = await startExportRig({ policy: restrictingPolicy({ [principalFixture.id]: hidden }), declaredTypesOf: withSecret, derived: [SAME_GADGET_RULE], entities: [SECRET], answer: pastTheCap, widgets: ['W-1', 'W-2'] });
      const policy = restrictingPolicy({ [principalFixture.id]: hidden });
      const logger = { warn: () => undefined };
      const access = createSourceAccess({ durableAudit: communitySeams().audit, mapping: rig.mapping, seams: { policy, audit: communitySeams().audit }, declaredTypesOf: withSecret, logger });
      const readRefs = createReadRefsService({ gate: rig.gate, access, audit: { record: () => Promise.resolve() }, logger });
      const coverage = { coverage: () => Promise.resolve({ notRetrieved: { value: 0, quality: 'exact' as const, scope: 'coverage' }, uncounted: 0 }) };
      const { id } = await rig.open();
      const stored = investigationResponseSchema.parse((await rig.app.inject({ method: 'GET', url: `/v1/investigations/${id}` })).json());
      const capture = createCaptureReader({ shownReader: createShownReader({ access, readRefs, coverage }), investigations: { stored: () => Promise.resolve(stored) }, access, databaseOf: sourceDatabaseOf(rig.mapping.sources), clock: Date.now, sourceIdentityHash: sourceIdentityOf(rig.mapping.sources), principal: principalFixture, traceId: 't', signal: new AbortController().signal });
      const pack = await capture({ investigationId: id, sourceId: 'demo', mask: false }, { entities: ENDS.slice(0, 2), edges: [], aggregates: [], derived: [KEPT] });
      if (hidden.entityTypes !== undefined) expectHiddenRefused(rig.executor.calls);
      await rig.stop();
      return { edges: pack.reading.edges, reads: pack.reads.map((read) => [read.templateId, read.partial]) };
    };
    const [restricted, free] = [await captured({ entityTypes: ['secret'] }), await captured({})];
    expect(restricted).toEqual(free);
    expect(restricted.reads).toContainEqual(['derived-edge-support', true]);
  });

  it.each([
    ['a picture of a view', { kind: 'view', format: 'png', entities: ENDS, edges: [], derived: [KEPT, LEFT_OUT] }],
    ['a table of relationships', { kind: 'table-csv', format: 'csv', tab: 'relationships', columns: ['from', 'to'], rows: [KEPT, LEFT_OUT], ends: ENDS }],
  ])('refuse %s that names it, whole', async (_name, body) => {
    const rig = await ruledRig(LOCAL_IDENTITY.principal.id);
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, body);
    const { code, details } = errorResponseSchema.parse(response.json()).error;
    expect([response.statusCode, code, errorDetailsSchema.parse(details).reason]).toEqual([400, 'INVALID_REQUEST', 'export-view-changed']);
    expect(rig.store.exports.rows).toHaveLength(0);
    await rig.stop();
  });

  it('refuse an evidence capture that names it as one naming a pair with no chain, with the same events', async () => {
    const rig = await ruledRig(principalFixture.id);
    const policy = restrictingPolicy({ [principalFixture.id]: { entityTypes: ['secret'] } });
    const logger = { warn: () => undefined };
    const access = createSourceAccess({ durableAudit: communitySeams().audit, mapping: rig.mapping, seams: { policy, audit: communitySeams().audit }, declaredTypesOf: withSecret, logger });
    const readRefs = createReadRefsService({ gate: rig.gate, access, audit: { record: () => Promise.resolve() }, logger });
    const coverage = { coverage: () => Promise.resolve({ notRetrieved: { value: 0, quality: 'exact' as const, scope: 'coverage' }, uncounted: 0 }) };
    const { id } = await rig.open();
    const stored = investigationResponseSchema.parse((await rig.app.inject({ method: 'GET', url: `/v1/investigations/${id}` })).json());
    const shown = createShownReader({ access, readRefs, coverage });
    const logs: ReadLog[] = [];
    const shownReader = {
      read: (input: Parameters<typeof shown.read>[0]) => {
        if (input.readLog !== undefined) logs.push(input.readLog);
        return shown.read(input);
      },
    };
    const capture = createCaptureReader({ shownReader, investigations: { stored: () => Promise.resolve(stored) }, access, databaseOf: sourceDatabaseOf(rig.mapping.sources), clock: Date.now, sourceIdentityHash: sourceIdentityOf(rig.mapping.sources), principal: principalFixture, traceId: 't', signal: new AbortController().signal });
    const scope = { investigationId: id, sourceId: 'demo', mask: false };
    const refused = async (to: typeof LEFT_OUT) => {
      const before = rig.events.length;
      await expect(capture(scope, { entities: ENDS, edges: [], aggregates: [], derived: [KEPT, to] })).rejects.toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'export-view-changed' } });
      const events = rig.events.slice(before).filter((event) => event.action !== 'source.schema_indexes').map((event) => [event.action, event.result, event.detail]);
      expect(JSON.stringify(events)).not.toContain('W-3');
      const entries = logs.at(-1)?.entries() ?? [];
      expect(entries.map((entry) => entry.templateId)).toContain('derived-edge-support');
      // an entry holds the request and its binding, and nothing of what the read found: no count, mark or hidden name
      for (const entry of entries) expect(Object.keys(entry).sort()).toEqual(['completedAt', 'params', 'partial', 'policyVersion', 'sourceIdentityHash', 'templateId', 'templateSha256', 'templateVersion']);
      // without the times, and with the end the caller named in the supports read put aside
      const log = entries.map(({ completedAt: _at, ...entry }) => (entry.templateId === 'derived-edge-support' ? JSON.stringify(entry).replaceAll(to.derived.to.stableId, 'ASKED') : JSON.stringify(entry))).join('\n');
      expect(log).not.toMatch(/secret/i);
      return { events, log };
    };
    expect(await refused(LEFT_OUT)).toEqual(await refused(derivedRef('same-gadget', 'W-1', 'W-9')));
    const { reads } = await capture(scope, { entities: ENDS, edges: [], aggregates: [], derived: [KEPT] });
    expect(reads.map((read) => read.templateId)).toContain('derived-edge-support');
    await rig.stop();
  });
});

/** `madeCount` is a number the customer keeps of what a widget was made from, hidden relationships included. */
const DEGREE = { degree: [{ type: 'MADE_FROM', direction: 'out', property: 'madeCount' }], filterable: ['madeCount'] };
const counted = (hidden: Hidden) => startExportRig({ policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), declaredTypesOf, widgetMapping: DEGREE, widgetProps: () => ({ madeCount: 4182 }) });

/** The file of one export of a widget, or the refusal of it. */
async function countedExport(hidden: Hidden, body: Readonly<Record<string, unknown>> & { readonly format: 'json' | 'csv' }) {
  const rig = await counted(hidden);
  const investigation = await rig.open();
  const response = await rig.create(investigation.id, body);
  let answer: { readonly file?: string; readonly status: number; readonly code?: unknown };
  if (response.statusCode >= 400) answer = { status: response.statusCode, code: errorResponseSchema.parse(response.json()).error.code };
  else {
    const created = createExportResponseSchema.parse(response.json());
    if (!('id' in created)) throw new Error('the export left no file');
    // a table's CSV file is the text itself, where a view's is a ZIP of them
    answer = { status: response.statusCode, file: textOf(body['kind'] === 'view' ? body.format : 'json', (await rig.download(created.id)).rawPayload) };
  }
  await rig.stop();
  return answer;
}

const table = (column: string) => ({ kind: 'table-csv', format: 'csv' as const, tab: 'entities', columns: ['entity', column], rows: [el('widget', 'W-1')] });
const view = (format: 'json' | 'csv') => ({ kind: 'view', format, entities: [el('widget', 'W-1')], edges: [] });
const HIDDEN_LINKS = { relationshipTypes: ['MADE_FROM'] };

describe('exports and evidence of a person a relationship type is hidden from, of a widget that holds a precomputed degree', () => {
  it.each(['json', 'csv'] as const)('writes nothing of it into a %s export of a view', async (format) => {
    const [restricted, free] = [await countedExport(HIDDEN_LINKS, view(format)), await countedExport({}, view(format))];
    expect(restricted.status).toBe(201);
    expect(restricted.file).not.toMatch(/4182|madeCount/);
    expect(free.file).toContain('4182');
  });

  it('refuses a table column named after it as one no type has, and writes a table without it', async () => {
    const [named, unheard, free] = [await countedExport(HIDDEN_LINKS, table('property:madeCount')), await countedExport(HIDDEN_LINKS, table('property:unheardOf')), await countedExport({}, table('property:madeCount'))];
    expect(named).toEqual(unheard);
    expect(named.status).toBe(400);
    expect(free.file).toContain('4182');
    expect((await countedExport(HIDDEN_LINKS, table('property:widgetId'))).file).not.toContain('4182');
  });

  it('writes nothing of it into the files of an evidence pack, and states no number for what is not retrieved', async () => {
    const [restricted, free] = [await packOf(HIDDEN_LINKS), await packOf({})];
    expect([...restricted.files.keys()]).toEqual([...free.files.keys()]);
    for (const [name, text] of restricted.files) expect(text, name).not.toMatch(/madeCount|[^0-9a-f]4182[^0-9a-f]/);
    expect(free.files.get('elements.jsonl')).toContain('4182');
    expect(restricted.completeness.notRetrieved).toEqual({ quality: 'unknown', scope: 'not yet retrieved' });
    expect(free.completeness.notRetrieved).toHaveProperty('value');
  });
});

const manifestSchema = z.object({ completeness: z.object({ notRetrieved: z.unknown() }) });

/** The files of the pack the capture route stores of one widget whose degree was previewed just before, each as text. */
async function packOf(hidden: Hidden) {
  const store = createStubEvidencePackStore();
  const capture = createCaptureRoute({ current: () => ({ ready: true, store, signer: testSigner }), audit: () => ({ record: () => Promise.resolve() }) });
  const rig = await startExportRig({
    policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }),
    declaredTypesOf,
    degreeVerdicts: NO_DEGREE_VERDICTS,
    widgetMapping: DEGREE,
    widgetProps: () => ({ madeCount: 4182 }),
    extension: { name: 'evidence', routeGroups: [{ routes: [capture] }] },
    answer: (call) => (call.templateId.startsWith('degree-preview') ? { status: 'rows', rows: [Object.fromEntries([...call.cypher.matchAll(/AS ([cp]\d+)/g)].map(([, name]) => [String(name), 9]))] } : undefined),
  });
  const investigation = await rig.open();
  const headers = { 'content-type': 'application/json' };
  const previewed = await rig.app.inject({ method: 'POST', url: '/v1/graph/preview-expansion', headers, payload: JSON.stringify({ sourceId: 'demo', ref: { entityType: 'widget', stableId: 'W-1' } }) });
  expect(previewed.statusCode, previewed.body).toBe(200);
  const captured = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { ...headers, 'idempotency-key': 'capture-key-00000001-abc' }, payload: JSON.stringify({ entities: [el('widget', 'W-1')], edges: [] }) });
  expect(captured.statusCode, captured.body).toBe(201);
  const pack = await store.read(evidencePackCreatedSchema.parse(captured.json()).packId);
  const files = new Map(readPack(pack?.bytes ?? new Uint8Array()).files.filter((file) => file.name !== 'SHA256SUMS.sig').map((file) => [file.name, Buffer.from(file.bytes).toString('utf8')]));
  await rig.stop();
  return { files, completeness: manifestSchema.parse(JSON.parse(files.get('manifest.json') ?? '{}')).completeness };
}

/** A coverage service that holds a preview of nine relationships for every entity, kept under a version the person still has. */
function coverageWithKeptPreviews(access: SourceAccess) {
  const preview: DegreePreview = { ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }, total: { value: 9, quality: 'exact', scope: 'degree' }, byType: [], byNeighborType: [], warnings: [], pageSize: 25, heavyOpThreshold: 1000 };
  const store: DegreeCache = { get: () => undefined, getForCoverage: () => preview, set: () => undefined, size: () => 1 };
  return createCoverageService({ access, verdicts: NO_DEGREE_VERDICTS, audit: { record: () => Promise.resolve() }, logger: { warn: () => undefined }, cache: { store } });
}

describe('what is not yet retrieved, for a person a type is hidden from', () => {
  it.each([['a view as JSON', view('json')], ['a view as CSV', view('csv')], ['a table', table('property:widgetId')]])('is unknown, with no number, in %s', async (_name, body) => {
    const { file } = await countedExport(HIDDEN_LINKS, body);
    expect(file).toContain('more not yet retrieved (1 entity not yet counted)');
    expect(file).not.toMatch(/\d not yet retrieved/);
  });

  /** What a capture and a case summary each read of one widget, while a preview of it is kept. */
  async function readWithKeptPreview(hidden: Hidden) {
    const rig = await counted(hidden);
    const policy = restrictingPolicy({ [principalFixture.id]: hidden });
    const logger = { warn: () => undefined };
    const access = createSourceAccess({ durableAudit: communitySeams().audit, mapping: rig.mapping, seams: { policy, audit: communitySeams().audit }, declaredTypesOf, logger });
    const readRefs = createReadRefsService({ gate: rig.gate, access, audit: { record: () => Promise.resolve() }, logger });
    const shownReader = createShownReader({ access, readRefs, coverage: coverageWithKeptPreviews(access) });
    const { id } = await rig.open();
    const stored = investigationResponseSchema.parse((await rig.app.inject({ method: 'GET', url: `/v1/investigations/${id}` })).json());
    const investigations = { stored: () => Promise.resolve(stored) };
    const call = { principal: principalFixture, traceId: 't', signal: new AbortController().signal };
    const scope = { investigationId: id, sourceId: 'demo', mask: false };
    const refs = { entities: [el('widget', 'W-1')], edges: [], aggregates: [], derived: [] };
    const capture = createCaptureReader({ shownReader, investigations, access, databaseOf: sourceDatabaseOf(rig.mapping.sources), clock: Date.now, sourceIdentityHash: sourceIdentityOf(rig.mapping.sources), ...call });
    const captured = (await capture(scope, refs)).reading;
    const summarized = await createElementsReader({ mapping: rig.mapping, shownReader, investigations, access, ...call })(scope, refs);
    await rig.stop();
    const countsOf = ({ notRetrieved, uncounted }: Pick<typeof summarized, 'notRetrieved' | 'uncounted'>) => ({ notRetrieved, uncounted });
    return { captured: countsOf(captured), summarized: countsOf(summarized) };
  }

  const unknown = { notRetrieved: { quality: 'unknown', scope: 'not yet retrieved' }, uncounted: 1 };
  const kept = { notRetrieved: { value: 9, quality: 'exact', scope: 'not yet retrieved' }, uncounted: 0 };

  it('is unknown in what is captured as evidence, whatever preview is kept', async () => {
    expect((await readWithKeptPreview(HIDDEN_LINKS)).captured).toEqual(unknown);
    expect((await readWithKeptPreview({})).captured).toEqual(kept);
  });

  it('is unknown in what a case summary reads, whatever preview is kept', async () => {
    expect((await readWithKeptPreview(HIDDEN_LINKS)).summarized).toEqual(unknown);
    expect((await readWithKeptPreview({})).summarized).toEqual(kept);
  });
});

describe('a file made before an element it names was labelled as a hidden type', () => {
  it('is refused and deleted: the read asked for the download leaves that element out', async () => {
    let labelled = false;
    const rig = await startExportRig({
      policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['gadget'] } }),
      declaredTypesOf,
      // the source answers as Neo4j would: a statement that leaves the hidden label out no longer matches a node that now carries it
      answer: (call) => (labelled && call.templateId === 'entity-load-many' && call.cypher.includes('Gadget') ? { status: 'rows', rows: [] } : undefined),
    });
    const investigation = await rig.open();
    const made = createExportResponseSchema.parse((await rig.create(investigation.id, view('json'))).json());
    if (!('id' in made)) throw new Error('the export left no file');
    labelled = true;
    const response = await rig.download(made.id);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'expired' });
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });
});

/** The role policy with a rule of hidden types the test can change. */
function ruledRolePolicy(hidden: () => readonly string[]): Seams['policy'] {
  const role = createRolePolicy();
  return {
    ...role,
    decideSource: async (request) => {
      const decided = await role.decideSource?.(request);
      if (decided === undefined) throw new Error('the role policy decides a source');
      return decided.allowed ? { ...decided, restrictedEntityTypes: [...hidden()] } : decided;
    },
  };
}

describe('a file after a grant on another source and a change of the hidden type rules', () => {
  it.each([
    ['is served where no type has come to be hidden', [], 200],
    ['is refused and deleted where the type that has come to be hidden is none it names', ['gadget'], 403],
    ['is refused and deleted where a type it names has come to be hidden', ['widget'], 403],
  ] as const)('%s', async (_name, hiddenSince, status) => {
    let hidden: readonly string[] = [];
    const started: Principal = { ...LOCAL_PRINCIPAL, id: LOCAL_IDENTITY.principal.id, role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
    const person = { now: started };
    const current = () => Promise.resolve(person.now);
    const rig = await startExportRig({ policy: ruledRolePolicy(() => hidden), principals: { resolve: current, current, again: current }, declaredTypesOf });
    const investigation = await rig.open();
    const made = createExportResponseSchema.parse((await rig.create(investigation.id, view('json'))).json());
    if (!('id' in made)) throw new Error('the export left no file');
    person.now = { ...started, grantsVersion: 2, grants: [...(started.grants ?? []), { sourceId: 'other', viewSensitive: false }] };
    hidden = hiddenSince;
    const response = await rig.download(made.id);
    expect(response.statusCode, response.body).toBe(status);
    expect(rig.store.exports.rows[0]).toMatchObject({ status: status === 200 ? 'ready' : 'expired' });
    await rig.stop();
  });
});
