import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createSourceAccess } from '../investigations/source-access.js';
import { createReadRefsService } from '../graph/read-refs-service.js';
import { createCaptureReader, sourceDatabaseOf } from '../graph/capture-reader.js';
import { sourceIdentityOf } from '../registry/identity-hash.js';
import { communitySeams } from '../seams/community-seams.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { createExportResponseSchema, errorDetailsSchema, errorResponseSchema, investigationResponseSchema } from '@neburyx/contracts';
import { el, exportWebRoot, linkRef, startExportRig } from '../testing/export-rig.js';
import { restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { principalFixture } from '../testing/principal-fixture.js';
import { createShownReader } from './shown-reader.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const declaredTypesOf = () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set(['MADE_FROM']) });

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

  it('records in an evidence pack no query that names a hidden type or label', async () => {
    const rig = await rigFor(principalFixture.id, { entityTypes: ['gadget'] });
    const policy = restrictingPolicy({ [principalFixture.id]: { entityTypes: ['gadget'] } });
    const logger = { warn: () => undefined };
    const { gate } = rig;
    const access = createSourceAccess({ mapping: rig.mapping, seams: { policy, audit: communitySeams().audit }, declaredTypesOf, logger });
    const readRefs = createReadRefsService({ gate, access, audit: { record: () => Promise.resolve() }, logger });
    const coverage = { coverage: () => Promise.resolve({ notRetrieved: { value: 0, quality: 'exact' as const, scope: 'coverage' }, uncounted: 0 }) };
    const { id } = await rig.open();
    const stored = investigationResponseSchema.parse((await rig.app.inject({ method: 'GET', url: `/v1/investigations/${id}` })).json());
    const capture = createCaptureReader({ shownReader: createShownReader({ readRefs, coverage }), investigations: { read: () => Promise.resolve(stored) }, access, databaseOf: sourceDatabaseOf(rig.mapping.sources), clock: Date.now, policyVersion: async () => (await access.requireView({ traceId: 't', principal: principalFixture, sourceId: 'demo' })).policyVersion, sourceIdentityHash: sourceIdentityOf(rig.mapping.sources), principal: principalFixture, traceId: 't', signal: new AbortController().signal });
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
