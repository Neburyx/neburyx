import { AppError } from '../errors.js';
import { AGGREGATE_MEMBERS_SCOPE, aggregateOriginText, derivedOriginText, exportFileSchema, exportSchema, ORIGIN_WORDS } from '@neburyx/contracts';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { AGGREGATE_SAMPLE_ID, AGGREGATE_SUMMARY_ID } from '../gate/templates/aggregate-evidence.js';
import { DERIVED_EDGE_SUPPORT_ID } from '../gate/templates/derived-edge-support.js';
import { aggregateRef, aggregateSampleRow, derivedRef, el, endIdsOf, exportWebRoot, linkRef, SAME_GADGET_RULE, sameGadgetChain, startExportRig, type ExportRig, type ExportRigOptions } from '../testing/export-rig.js';
import { rmSync } from 'node:fs';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const HOSTILE_NAME = '=HYPERLINK("http://bad.example.test","x")';

/** Widgets with a key property pair, a numeric score with a unit and a time, so every kind of cell has a value to show. */
const TABLE_RIG: ExportRigOptions = {
  widgets: (id) => /^W-\d+$/.test(id),
  name: (id) => (id === 'W-3' ? HOSTILE_NAME : `Owner ${id}`),
  widgetMapping: { display: { key_properties: ['widgetId', 'ownerName'] }, filterable: ['score', 'seenAt'], property_display: { score: { label: 'Score', unit: 'pts' } } },
  widgetProps: (id) => (id === 'W-2' ? { score: -12, seenAt: { $type: 'dateTime', value: '2026-10-28T11:40:12+02:00' } } : { score: 7 }),
};

const table = (overrides: Readonly<Record<string, unknown>> = {}) => ({ kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', 'type', 'keyProperty', 'source', 'property:score', 'property:seenAt'], rows: [el('widget', 'W-2'), el('widget', 'W-1')], ...overrides });

const fileLines = async (rig: ExportRig): Promise<readonly string[]> => {
  const [row] = rig.store.exports.rows;
  const bytes = await rig.files.read(row?.storageKey ?? '');
  return (bytes?.toString('utf8') ?? '').replace(/^﻿/, '').split('\r\n').filter((line) => line.length > 0);
};

const MEMBERS = 4;
const OBSERVED = { $type: 'dateTime', value: '2026-10-03T12:00:00Z' };

/** Answers every aggregate with its two ends, one member in the sample and `MEMBERS` in its summary, and every rule-derived relationship with one chain through a gadget. */
const ruledAnswer = (call: ExecuteCall): ExecuteOutcome | undefined => {
  const [from = '', to = ''] = endIdsOf(call);
  if (call.templateId === AGGREGATE_SAMPLE_ID) return { status: 'rows', rows: [aggregateSampleRow(from, to)] };
  if (call.templateId === AGGREGATE_SUMMARY_ID) return { status: 'rows', rows: [{ members: MEMBERS, first: OBSERVED, last: OBSERVED }] };
  if (call.templateId === DERIVED_EDGE_SUPPORT_ID) return { status: 'rows', rows: [sameGadgetChain(from, to)] };
  return undefined;
};

const reads = (rig: ExportRig): number => rig.executor.calls.filter((call) => call.templateId === 'entity-load-many').length;

describe('POST /v1/investigations/{id}/exports with kind table-csv', () => {
  it('stores one CSV file of the requested rows and columns, in the order asked, each cell from the read', async () => {
    const rig = await startExportRig(TABLE_RIG);
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, table());
    expect(response.statusCode).toBe(201);
    expect(exportSchema.parse(response.json())).toMatchObject({ status: 'ready', format: 'csv', filename: expect.stringMatching(/^neburyx-table-\d{8}T\d{6}Z\.csv$/) });
    expect(rig.store.exports.rows[0]).toMatchObject({ kind: 'table-csv', format: 'csv', status: 'ready' });
    const lines = await fileLines(rig);
    expect(lines.slice(0, 6)).toEqual(['"# source: demo"', expect.stringMatching(/^"# exported time: /), '"# scope: current view (partial)"', expect.stringMatching(/^"# coverage: 2 shown/), '"# masking: off"', '"# table: Entities · 2 rows"']);
    expect(lines[6]).toBe('"Entity","Type","Key property","Source","Score (pts)","seenAt"');
    expect(lines.slice(7)).toEqual(['"Owner W-2","Widget","W-2 · Owner W-2","demo",-12,"2026-10-28T09:40:12Z"', '"Owner W-1","Widget","W-1 · Owner W-1","demo",7,']);
    await rig.stop();
  });

  it('neutralises a hostile value from the source, in the title and in the key property', async () => {
    const rig = await startExportRig(TABLE_RIG);
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, table({ rows: [el('widget', 'W-3')] }))).statusCode).toBe(201);
    const quoted = `'${HOSTILE_NAME.replace(/"/g, '""')}`;
    expect((await fileLines(rig))[7]).toBe(`"${quoted}","Widget","W-3 · ${HOSTILE_NAME.replace(/"/g, '""')}","demo",7,`);
    await rig.stop();
  });

  it('masks what the gate masks when the request asks for it, and says so in the header', async () => {
    const rig = await startExportRig(TABLE_RIG);
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, table({ mask: true, columns: ['entity', 'keyProperty'] }))).statusCode).toBe(201);
    const lines = await fileLines(rig);
    expect(lines[4]).toBe('"# masking: 1 critical fields masked"');
    expect(lines.slice(7)).toEqual(['"O••• W•••","W-2 · O••• W•••"', '"O••• W•••","W-1 · O••• W•••"']);
    expect(rig.store.exports.rows[0]).toMatchObject({ masked: true, maskedFieldCount: 1 });
    await rig.stop();
  });

  it.each([
    ['an extra field carrying a value', table({ title: 'typed in the browser' })],
    ['a row of the other tab', table({ rows: [linkRef('L-1')] })],
    ['the same row twice', table({ rows: [el('widget', 'W-1'), el('widget', 'W-1')] })],
    ['the same column twice', table({ columns: ['entity', 'entity'] })],
    ['a column the tab does not have', table({ columns: ['entity', 'origin'] })],
    ['a column of no known kind', table({ columns: ['entity', 'colour'] })],
    ['a property the listed types do not map', table({ columns: ['entity', 'property:linkId'] })],
    ['an empty property key', table({ columns: ['entity', 'property:'] })],
    ['no row', table({ rows: [] })],
    ['no column', table({ columns: [] })],
    ['the JSON format', table({ format: 'json' })],
    ['the picture format', table({ format: 'png' })],
    ['a summary token', table({ summaryToken: 'token' })],
    ['an unknown tab', table({ tab: 'groups' })],
  ])('refuses %s with INVALID_REQUEST, reading nothing and storing nothing', async (_name, body) => {
    const rig = await startExportRig(TABLE_RIG);
    const investigation = await rig.open();
    const before = reads(rig);
    const response = await rig.create(investigation.id, body);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'INVALID_REQUEST' } });
    expect(response.json().error.details).toBeUndefined();
    expect(reads(rig)).toBe(before);
    expect(rig.store.exports.rows).toHaveLength(0);
    await rig.stop();
  });

  it('refuses more listed entities than the limit whole, naming the limit, and takes exactly the limit', async () => {
    const rig = await startExportRig(TABLE_RIG);
    const investigation = await rig.open();
    const many = (count: number) => Array.from({ length: count }, (_unused, index) => el('widget', `W-${index + 1}`));
    const before = reads(rig);
    const over = await rig.create(investigation.id, table({ rows: many(301) }));
    expect(over.statusCode).toBe(400);
    expect(over.json().error).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'export-too-large', maxEntities: 300, maxRelationships: 300, maxAggregates: 100, exceeded: 'entities' } });
    expect(reads(rig)).toBe(before);
    expect(rig.store.exports.rows).toHaveLength(0);
    const at = await rig.create(investigation.id, table({ rows: many(300) }));
    expect(at.statusCode).toBe(201);
    expect((await fileLines(rig)).filter((line) => !line.startsWith('"#'))).toHaveLength(301);
    await rig.stop();
  });

  it('refuses the whole export when a listed row does not come back from the read', async () => {
    const rig = await startExportRig({ ...TABLE_RIG, widgets: ['W-1'] });
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, table());
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'export-view-changed' } });
    expect(rig.store.exports.rows).toHaveLength(0);
    await rig.stop();
  });

  it('records the export with its kind, tab and counts in the same transaction, and keeps no file when that write fails', async () => {
    const audited = await startExportRig(TABLE_RIG);
    const opened = await audited.open();
    expect((await audited.create(opened.id, table())).statusCode).toBe(201);
    expect(audited.events.filter((event) => event.action === 'export.create')).toEqual([expect.objectContaining({ result: 'success', detail: { export: { format: 'csv', kind: 'table-csv', tab: 'entities', rows: 2, columns: 6, entities: 2, relationships: 0, maskedFields: 0 } } })]);
    await audited.stop();

    const failing = await startExportRig({ ...TABLE_RIG, failAudit: (action) => action === 'export.create' });
    const investigation = await failing.open();
    const response = await failing.create(investigation.id, table());
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE', retryable: true } });
    expect(failing.store.exports.rows).toEqual([expect.objectContaining({ status: 'failed', storageKey: null })]);
    expect(await failing.files.list()).toEqual([]);
    await failing.stop();
  });

  it('replays the same key and body as the same export, and refuses the key with another body', async () => {
    const rig = await startExportRig(TABLE_RIG);
    const investigation = await rig.open();
    const key = rig.newKey();
    const first = await rig.create(investigation.id, table(), key);
    const again = await rig.create(investigation.id, table(), key);
    expect(again.statusCode).toBe(201);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.json().id).toBe(first.json().id);
    for (const changed of [table({ columns: ['entity'] }), table({ rows: [el('widget', 'W-1')] }), table({ mask: true })]) {
      const reused = await rig.create(investigation.id, changed, key);
      expect(reused.statusCode).toBe(409);
      expect(reused.json()).toMatchObject({ error: { code: 'CONFLICT' } });
    }
    expect(rig.store.exports.rows).toHaveLength(1);
    await rig.stop();
  });

  it('downloads the file as CSV text under its own name', async () => {
    const rig = await startExportRig(TABLE_RIG);
    const investigation = await rig.open();
    const record = exportSchema.parse((await rig.create(investigation.id, table())).json());
    const download = await rig.download(record.id);
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(download.headers['content-disposition']).toBe(`attachment; filename="${record.filename ?? ''}"`);
    expect(download.body).toContain('"# table: Entities · 2 rows"');
    await rig.stop();
  });
});

describe('Neighbors (loaded) and Last observed (UTC) in a table export', () => {
  const DATED: Readonly<Record<string, string>> = { 'L-1': '2026-10-01T08:00:00Z', 'L-2': '2026-10-05T09:30:00+02:00' };
  const SUPPORTED: ExportRigOptions = {
    ...TABLE_RIG,
    linkMapping: { observed_at: 'seenAt' },
    links: ['L-1', 'L-2', 'L-3', 'L-9'],
    linkFrom: (id) => (id === 'L-3' ? 'W-2' : id === 'L-9' ? 'W-5' : 'W-1'),
    linkProps: (id) => (DATED[id] === undefined ? {} : { seenAt: { $type: 'dateTime', value: DATED[id] } }),
  };
  const supported = (overrides: Readonly<Record<string, unknown>> = {}) => table({ columns: ['entity', 'neighbors', 'lastObserved'], supporting: { edges: [linkRef('L-1'), linkRef('L-2'), linkRef('L-3')], loaded: [el('gadget', 'GT-1')] }, ...overrides });
  const aggregateOf = (from: string) => ({ sourceId: 'demo', aggregate: { type: 'MADE_FROM', from: el('widget', from), to: el('gadget', 'GT-1') } });
  const edgeReads = (rig: ExportRig): number => rig.executor.calls.filter((call) => call.templateId === 'edge-load-many').length;

  it('counts the distinct loaded neighbours and takes the latest observed time from the supporting relationships, writing none of their values', async () => {
    const rig = await startExportRig(SUPPORTED);
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, supported())).statusCode).toBe(201);
    const lines = await fileLines(rig);
    expect(lines[6]).toBe('"Entity","Neighbors (loaded)","Last observed (UTC)"');
    expect(lines.slice(7)).toEqual(['"Owner W-2",1,', '"Owner W-1",1,"2026-10-05T07:30:00Z"']);
    expect(lines.join('\n')).not.toContain('L-1');
    expect(rig.events.find((event) => event.action === 'export.create')?.detail).toMatchObject({ export: { rows: 2, entities: 2, relationships: 3 } });
    await rig.stop();
  });

  it('counts as a neighbour only an end named as loaded, and still takes the time from a relationship whose other end is not loaded', async () => {
    const rig = await startExportRig(SUPPORTED);
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, supported({ supporting: { edges: [linkRef('L-1'), linkRef('L-2'), linkRef('L-3')] } }))).statusCode).toBe(201);
    expect((await fileLines(rig)).slice(7)).toEqual(['"Owner W-2",0,', '"Owner W-1",0,"2026-10-05T07:30:00Z"']);
    await rig.stop();
  });

  it('refuses the same when the writer rejects the event of the refusal', async () => {
    const rig = await startExportRig({ ...SUPPORTED, directAudit: true, failAudit: (action) => action === 'export.create' });
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, supported({ supporting: { edges: [linkRef('L-1')], loaded: [el('gadget', 'GT-1'), el('widget', 'W-7')] } }));
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVALID_REQUEST');
    await rig.stop();
  });

  it('refuses an end named as loaded that no supporting relationship has, with no file, and records the refusal', async () => {
    const rig = await startExportRig(SUPPORTED);
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, supported({ supporting: { edges: [linkRef('L-1')], loaded: [el('gadget', 'GT-1'), el('widget', 'W-7')] } }));
    expect(response.statusCode).toBe(400);
    expect(response.json().error.details).toBeUndefined();
    expect(rig.store.exports.rows).toHaveLength(0);
    expect(rig.events.filter((event) => event.action === 'export.create')).toEqual([expect.objectContaining({ result: 'refused', detail: { export: { format: 'csv', kind: 'table-csv', tab: 'entities', refusal: 'ends-not-matching' } } })]);
    await rig.stop();
  });

  it('counts no neighbour and leaves the time empty with no supporting relationship', async () => {
    const rig = await startExportRig(SUPPORTED);
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, table({ columns: ['entity', 'neighbors', 'lastObserved'] }))).statusCode).toBe(201);
    expect((await fileLines(rig)).slice(7)).toEqual(['"Owner W-2",0,', '"Owner W-1",0,']);
    await rig.stop();
  });

  it.each([
    ['more supporting stored relationships than the limit', { edges: Array.from({ length: 301 }, (_unused, index) => linkRef(`L-${index}`)) }, 'relationships'],
    ['more supporting aggregates than the limit', { aggregates: Array.from({ length: 101 }, (_unused, index) => ({ sourceId: 'demo', aggregate: { type: 'MADE_FROM', from: el('widget', 'W-1'), to: el('gadget', `GT-${index}`) } })) }, 'aggregates'],
  ])('refuses %s whole, naming the limit, before any read', async (_name, supporting, exceeded) => {
    const rig = await startExportRig(SUPPORTED);
    const investigation = await rig.open();
    const before = reads(rig) + edgeReads(rig);
    const response = await rig.create(investigation.id, supported({ supporting }));
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'export-too-large', maxRelationships: 300, maxAggregates: 100, exceeded } });
    expect(reads(rig) + edgeReads(rig)).toBe(before);
    expect(rig.store.exports.rows).toHaveLength(0);
    await rig.stop();
  });

  it('takes exactly the limit of supporting stored relationships', async () => {
    const many = Array.from({ length: 300 }, (_unused, index) => `L-${index}`);
    const rig = await startExportRig({ ...SUPPORTED, links: many, linkFrom: () => 'W-1' });
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, supported({ supporting: { edges: many.map(linkRef), loaded: [el('gadget', 'GT-1')] } }));
    expect(response.statusCode).toBe(201);
    expect((await fileLines(rig)).slice(7)).toEqual(['"Owner W-2",0,', '"Owner W-1",1,"2026-10-05T07:30:00Z"']);
    expect(rig.events.find((event) => event.action === 'export.create')?.detail).toMatchObject({ export: { rows: 2, entities: 2, relationships: 300 } });
    await rig.stop();
  });

  it('takes exactly the limit of supporting aggregates', async () => {
    const rig = await startExportRig({ ...SUPPORTED, answer: ruledAnswer });
    const investigation = await rig.open();
    const aggregates = Array.from({ length: 100 }, (_unused, index) => aggregateRef('W-1', `GT-${index}`));
    const response = await rig.create(investigation.id, supported({ supporting: { edges: [], aggregates } }));
    expect(response.statusCode).toBe(201);
    expect((await fileLines(rig)).slice(7)).toEqual(['"Owner W-2",0,', '"Owner W-1",0,"2026-10-03T12:00:00Z"']);
    expect(rig.executor.calls.filter((call) => call.templateId === AGGREGATE_SUMMARY_ID)).toHaveLength(100);
    expect(rig.events.find((event) => event.action === 'export.create')?.detail).toMatchObject({ export: { rows: 2, entities: 2, relationships: 100 } });
    await rig.stop();
  });

  it.each([
    ['supporting relationships with no computed column', table({ supporting: { edges: [linkRef('L-1')] } })],
    ['an aggregate that touches no listed entity', supported({ supporting: { aggregates: [aggregateOf('W-7')] } })],
    ['a stored relationship whose end types are not listed', supported({ supporting: { edges: [{ ...linkRef('L-1'), from: 'gadget' }] } })],
  ])('refuses %s with INVALID_REQUEST before any read', async (_name, body) => {
    const rig = await startExportRig(SUPPORTED);
    const investigation = await rig.open();
    const before = reads(rig) + edgeReads(rig);
    const response = await rig.create(investigation.id, body);
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVALID_REQUEST');
    expect(reads(rig) + edgeReads(rig)).toBe(before);
    expect(rig.store.exports.rows).toHaveLength(0);
    await rig.stop();
  });

  it('refuses a stored relationship whose read ends touch no listed entity after exactly one bounded read, writing nothing and naming no entity', async () => {
    const rig = await startExportRig(SUPPORTED);
    const investigation = await rig.open();
    const before = rig.executor.calls.length;
    const response = await rig.create(investigation.id, supported({ supporting: { edges: [linkRef('L-9')] } }));
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(response.json().error.details).toBeUndefined();
    expect(response.body).not.toMatch(/W-5|Owner/);
    const edgeCalls = rig.executor.calls.slice(before).filter((call) => call.templateId === 'edge-load-many');
    expect(edgeCalls).toHaveLength(1);
    expect(edgeCalls[0]?.parameters['refs']).toHaveLength(1);
    expect(rig.store.exports.rows).toHaveLength(0);
    expect(await rig.files.list()).toEqual([]);
    expect(rig.events.filter((event) => event.action === 'export.create')).toEqual([expect.objectContaining({ result: 'refused', detail: { export: { format: 'csv', kind: 'table-csv', tab: 'entities', refusal: 'support-not-listed' } } })]);
    await rig.stop();
  });

  it('refuses the whole export when a supporting relationship does not come back from the read', async () => {
    const rig = await startExportRig(SUPPORTED);
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, supported({ supporting: { edges: [linkRef('L-1'), linkRef('L-404')] } }));
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'export-view-changed' } });
    expect(rig.store.exports.rows).toHaveLength(0);
    await rig.stop();
  });
});

describe('the Relationships tab of a table export', () => {
  const RELATED: ExportRigOptions = {
    ...TABLE_RIG,
    linkMapping: { observed_at: 'seenAt' },
    links: ['L-1', 'L-2', 'L-3'],
    linkFrom: (id) => (id === 'L-3' ? 'W-2' : 'W-1'),
    linkProps: (id) => (id === 'L-2' ? { seenAt: { $type: 'dateTime', value: '2026-10-05T09:30:00+02:00' } } : {}),
  };
  const ENDS = [el('widget', 'W-1'), el('gadget', 'GT-1')];
  const relationships = (overrides: Readonly<Record<string, unknown>> = {}) => ({ kind: 'table-csv', format: 'csv', tab: 'relationships', columns: ['relationship', 'from', 'to', 'origin', 'lastObserved', 'source', 'property:linkId'], rows: [linkRef('L-2'), linkRef('L-1')], ends: ENDS, ...overrides });

  it('lists the relationships in the order asked, naming the ends by their read titles, with the origin and the relationship\'s own time', async () => {
    const rig = await startExportRig(RELATED);
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, relationships())).statusCode).toBe(201);
    const lines = await fileLines(rig);
    expect(lines[3]).toMatch(/^"# coverage: 2 shown/);
    expect(lines[5]).toBe('"# table: Relationships · 2 rows"');
    expect(lines[6]).toBe('"Relationship","From","To","Origin","Last observed (UTC)","Source","linkId"');
    expect(lines.slice(7)).toEqual(['"MADE_FROM","Owner W-1","GT-1","Stored","2026-10-05T07:30:00Z","demo","L-2"', '"MADE_FROM","Owner W-1","GT-1","Stored",,"demo","L-1"']);
    await rig.stop();
  });

  it('masks an end named by a masked title when the request asks for it', async () => {
    const rig = await startExportRig(RELATED);
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, relationships({ mask: true, columns: ['relationship', 'from'] }))).statusCode).toBe(201);
    const lines = await fileLines(rig);
    expect(lines[4]).toBe('"# masking: 1 critical fields masked"');
    expect(lines.slice(7)).toEqual(['"MADE_FROM","O••• W•••"', '"MADE_FROM","O••• W•••"']);
    await rig.stop();
  });

  it.each([
    ['more listed stored relationships than the limit', { rows: Array.from({ length: 301 }, (_unused, index) => linkRef(`L-${index}`)) }, 'relationships'],
    ['more listed aggregates than the limit', { rows: Array.from({ length: 101 }, (_unused, index) => ({ sourceId: 'demo', aggregate: { type: 'MADE_FROM', from: el('widget', 'W-1'), to: el('gadget', `GT-${index}`) } })), ends: [el('widget', 'W-1')], columns: ['relationship'] }, 'aggregates'],
    ['more ends than the entity limit', { ends: Array.from({ length: 301 }, (_unused, index) => el('widget', `W-${index + 1}`)) }, 'entities'],
  ])('refuses %s whole, naming the limit, before any read', async (_name, overrides, exceeded) => {
    const rig = await startExportRig(RELATED);
    const investigation = await rig.open();
    const before = rig.executor.calls.length;
    const response = await rig.create(investigation.id, relationships(overrides));
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'export-too-large', exceeded } });
    expect(rig.executor.calls.slice(before).filter((call) => call.templateId.endsWith('-many'))).toEqual([]);
    expect(rig.store.exports.rows).toHaveLength(0);
    await rig.stop();
  });

  it('takes exactly the limit of listed stored relationships', async () => {
    const many = Array.from({ length: 300 }, (_unused, index) => `L-${index}`);
    const rig = await startExportRig({ ...RELATED, links: many, linkFrom: () => 'W-1' });
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, relationships({ rows: many.map(linkRef), columns: ['relationship'] }));
    expect(response.json()).toMatchObject({ status: 'ready' });
    await rig.stop();
  });

  it.each([
    ['an end left out', { ends: [el('widget', 'W-1')] }],
    ['an extra end no listed relationship has', { ends: [...ENDS, el('widget', 'W-2')] }],
    ['the ends of another relationship', { rows: [linkRef('L-3')] }],
    ['a relationship named against its direction', { rows: [{ ...linkRef('L-1'), from: 'gadget', to: 'widget' }], columns: ['relationship', 'from', 'to'] }],
    ['an end of a type no listed relationship joins', { ends: [...ENDS, { sourceId: 'demo', entityType: 'other', stableId: 'O-1' }] }],
    ['the same entity named as an end twice', { ends: [...ENDS, el('widget', 'W-1')] }],
  ])('refuses %s with INVALID_REQUEST, no detail and no file, and records the refusal', async (_name, overrides) => {
    const rig = await startExportRig(RELATED);
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, relationships(overrides));
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVALID_REQUEST');
    expect(response.json().error.details).toBeUndefined();
    expect(response.body).not.toMatch(/W-\d|GT-1|Owner/);
    expect(rig.store.exports.rows).toHaveLength(0);
    expect(await rig.files.list()).toEqual([]);
    expect(rig.events.filter((event) => event.action === 'export.create')).toEqual([expect.objectContaining({ result: 'refused', detail: { export: { format: 'csv', kind: 'table-csv', tab: 'relationships', refusal: 'ends-not-matching' } } })]);
    await rig.stop();
  });

  it.each([
    ['no ends', { ends: undefined }, undefined],
    ['a listed relationship that does not come back', { rows: [linkRef('L-2'), linkRef('L-404')] }, 'export-view-changed'],
  ])('refuses %s, making no file', async (_name, overrides, reason) => {
    const rig = await startExportRig(RELATED);
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, relationships(overrides));
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVALID_REQUEST');
    expect(response.json().error.details?.reason).toBe(reason);
    expect(rig.store.exports.rows).toHaveLength(0);
    await rig.stop();
  });

  it('writes a stored, an aggregated and a rule-derived relationship in the order asked, each with the origin the table words and its ends named from the read', async () => {
    const rig = await startExportRig({ ...RELATED, derived: [SAME_GADGET_RULE], answer: ruledAnswer });
    const investigation = await rig.open();
    const rows = [derivedRef('same-gadget', 'W-1', 'W-2'), linkRef('L-1'), aggregateRef('W-2')];
    const response = await rig.create(investigation.id, relationships({ rows, ends: [el('widget', 'W-1'), el('widget', 'W-2'), el('gadget', 'GT-1')], columns: ['from', 'to', 'origin'] }));
    expect(response.statusCode).toBe(201);
    const lines = await fileLines(rig);
    expect(lines[5]).toBe('"# table: Relationships · 3 rows"');
    expect(lines[6]).toBe('"From","To","Origin"');
    expect(lines.slice(7)).toEqual([
      `"Owner W-1","Owner W-2","${derivedOriginText({ ruleId: 'same-gadget', ruleVersion: 3 })}"`,
      `"Owner W-1","GT-1","${ORIGIN_WORDS.stored}"`,
      `"Owner W-2","GT-1","${aggregateOriginText({ value: MEMBERS, quality: 'exact', scope: AGGREGATE_MEMBERS_SCOPE })}"`,
    ]);
    expect(rig.events.find((event) => event.action === 'export.create')?.detail).toMatchObject({ export: { tab: 'relationships', rows: 3, entities: 3, relationships: 3 } });
    await rig.stop();
  });

  describe('the shared limit of aggregated and rule-derived relationships', () => {
    const aggregates = (count: number) => Array.from({ length: count }, (_unused, index) => aggregateRef(`W-${index + 1}`));
    const ruled = (count: number) => Array.from({ length: count }, (_unused, index) => derivedRef('same-gadget', 'W-1', `W-${index + 2}`));
    const endsOf = (count: number) => [...Array.from({ length: count }, (_unused, index) => el('widget', `W-${index + 1}`)), el('gadget', 'GT-1')];
    const RULED: ExportRigOptions = { ...RELATED, derived: [SAME_GADGET_RULE], answer: ruledAnswer };

    it('takes exactly 100 of the two kinds together', async () => {
      const rig = await startExportRig(RULED);
      const investigation = await rig.open();
      const response = await rig.create(investigation.id, relationships({ rows: [...aggregates(60), ...ruled(40)], ends: endsOf(60), columns: ['from', 'to', 'origin'] }));
      expect(response.statusCode).toBe(201);
      const lines = (await fileLines(rig)).slice(7);
      expect(lines).toHaveLength(100);
      expect(lines[0]).toBe(`"Owner W-1","GT-1","${aggregateOriginText({ value: MEMBERS, quality: 'exact', scope: AGGREGATE_MEMBERS_SCOPE })}"`);
      expect(lines[99]).toBe(`"Owner W-1","Owner W-41","${derivedOriginText({ ruleId: 'same-gadget', ruleVersion: 3 })}"`);
      await rig.stop();
    });

    it('refuses 101 of the two kinds together whole, naming the aggregate limit, before any read and with no file', async () => {
      const rig = await startExportRig(RULED);
      const investigation = await rig.open();
      const before = rig.executor.calls.length;
      const response = await rig.create(investigation.id, relationships({ rows: [...aggregates(61), ...ruled(40)], ends: endsOf(61), columns: ['from', 'to', 'origin'] }));
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'export-too-large', maxAggregates: 100, exceeded: 'aggregates' } });
      expect(rig.executor.calls.slice(before).filter((call) => [AGGREGATE_SAMPLE_ID, AGGREGATE_SUMMARY_ID, DERIVED_EDGE_SUPPORT_ID].includes(call.templateId) || call.templateId.endsWith('-many'))).toEqual([]);
      expect(rig.store.exports.rows).toHaveLength(0);
      expect(await rig.files.list()).toEqual([]);
      await rig.stop();
    });
  });

  it('refuses ends on the Entities tab', async () => {
    const rig = await startExportRig(RELATED);
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, table({ ends: ENDS }))).statusCode).toBe(400);
    await rig.stop();
  });
});

describe('a Viewer and a table export', () => {
  const rigFor = async () => {
    const person: { role: 'investigator' | 'viewer' | null } = { role: 'investigator' };
    const rig = await startExportRig({ ...TABLE_RIG, principal: () => person, capabilities: () => 'by-role' });
    const investigation = await rig.open();
    return { rig, investigation, person };
  };
  const refusedCreates = (rig: ExportRig) => rig.events.filter((event) => event.action === 'export.create' && event.result === 'denied');
  const viewOf = (format: 'json' | 'csv' | 'png') => ({ kind: 'view', format, entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], edges: [], aggregates: [], derived: [] });
  const kept = async (rig: ExportRig) => JSON.stringify([rig.store.exports.rows, rig.store.exports.keys, await rig.files.list()]);
  const storedBeside = async (rig: ExportRig) => JSON.stringify([rig.store.exports.keys, await rig.files.list()]);
  const downloads = (rig: ExportRig) => rig.events.filter((event) => event.action === 'export.download');
  const carriesNoData = (answer: { headers: Record<string, unknown>; body: string }) => {
    expect(String(answer.headers['content-type'])).toContain('application/json');
    expect(answer.body).not.toContain('Owner W-');
  };

  it('is refused at create before anything is read, and the refusal is recorded', async () => {
    const { rig, investigation, person } = await rigFor();
    person.role = 'viewer';
    const before = rig.executor.calls.length;
    const stored = await kept(rig);
    const response = await rig.create(investigation.id, table());
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'export-not-allowed' } } });
    expect(rig.executor.calls.length).toBe(before);
    expect(await kept(rig)).toBe(stored);
    expect(refusedCreates(rig)).toEqual([expect.objectContaining({ actorRole: 'viewer', sourceId: 'demo', detail: { export: { format: 'csv', kind: 'table-csv', tab: 'entities', refusal: 'export-not-allowed' } } })]);
    await rig.stop();
  });

  it.each(['json', 'csv', 'png'] as const)('is refused a %s of the view too', async (format) => {
    const { rig, investigation, person } = await rigFor();
    person.role = 'viewer';
    const before = rig.executor.calls.length;
    const stored = await kept(rig);
    const response = await rig.create(investigation.id, viewOf(format));
    expect(response.statusCode).toBe(403);
    expect(rig.executor.calls.length).toBe(before);
    expect(await kept(rig)).toBe(stored);
    expect(refusedCreates(rig)).toEqual([expect.objectContaining({ detail: { export: { format, refusal: 'export-not-allowed' } } })]);
    await rig.stop();
  });

  it('is refused a key that succeeded before the person became a Viewer, and no answer is replayed', async () => {
    const { rig, investigation, person } = await rigFor();
    const key = rig.newKey();
    expect((await rig.create(investigation.id, table(), key)).statusCode).toBe(201);
    person.role = 'viewer';
    const stored = await kept(rig);
    const again = await rig.create(investigation.id, table(), key);
    expect(again.statusCode).toBe(403);
    expect(again.headers['idempotent-replay']).toBeUndefined();
    expect(await kept(rig)).toBe(stored);
    await rig.stop();
  });

  it('cannot download a file made before the requester became a Viewer: the file is deleted and the export expires', async () => {
    const { rig, investigation, person } = await rigFor();
    const record = exportSchema.parse((await rig.create(investigation.id, table())).json());
    person.role = 'viewer';
    const refused = await rig.download(record.id);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'export-not-allowed' } } });
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'expired', storageKey: null });
    expect(await rig.files.list()).toEqual([]);
    await vi.waitFor(() => expect(rig.events.filter((event) => event.action === 'export.download')).toEqual([expect.objectContaining({ result: 'denied', actorRole: 'viewer', sourceId: 'demo', detail: { export: { format: 'csv', refusal: 'export-not-allowed' } } })]));
    await rig.stop();
  });

  it.each(['json', 'csv'] as const)('cannot download a %s of the view made before the requester became a Viewer', async (format) => {
    const { rig, investigation, person } = await rigFor();
    const record = exportSchema.parse((await rig.create(investigation.id, viewOf(format))).json());
    person.role = 'viewer';
    const keys = JSON.stringify(rig.store.exports.keys);
    const refused = await rig.download(record.id);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'export-not-allowed' } } });
    carriesNoData(refused);
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'expired', storageKey: null });
    expect(await rig.files.list()).toEqual([]);
    expect(JSON.stringify(rig.store.exports.keys)).toBe(keys);
    await vi.waitFor(() => expect(downloads(rig)).toEqual([expect.objectContaining({ result: 'denied', actorRole: 'viewer', sourceId: 'demo', detail: { export: { format, refusal: 'export-not-allowed' } } })]));
    await rig.stop();
  });

  it('is told neither the name nor the size of an export made before the requester became a Viewer', async () => {
    const { rig, investigation, person } = await rigFor();
    const record = exportSchema.parse((await rig.create(investigation.id, table())).json());
    person.role = 'viewer';
    const read = await rig.get(record.id);
    expect(read.statusCode).toBe(403);
    expect(read.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'export-not-allowed' } } });
    expect(read.body).not.toContain(record.filename);
    await rig.stop();
  });

  it('refuses a person who has lost every role: create, a replayed key and the download', async () => {
    const { rig, investigation, person } = await rigFor();
    const key = rig.newKey();
    const record = exportSchema.parse((await rig.create(investigation.id, table(), key)).json());
    person.role = null;
    const before = rig.executor.calls.length;
    const keys = JSON.stringify(rig.store.exports.keys);
    const answers = [await rig.create(investigation.id, table()), await rig.create(investigation.id, table(), key), await rig.download(record.id)];
    expect(answers.map((answer) => answer.statusCode)).toEqual([403, 403, 403]);
    for (const answer of answers) carriesNoData(answer);
    expect(answers[1]?.headers['idempotent-replay']).toBeUndefined();
    expect(rig.executor.calls.length).toBe(before);
    expect(rig.store.exports.rows).toHaveLength(1);
    expect(JSON.stringify(rig.store.exports.keys)).toBe(keys);
    // a person with no role is refused before any handler, so the file stays until it expires
    expect(await rig.files.list()).toHaveLength(1);
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'ready' });
    await rig.stop();
  });

  it.each([
    ['an ordinary error', new Error('the policy is down')],
    ['an error of the application, which would choose its own answer', new AppError('ACCESS_DENIED', { reason: 'export-not-allowed' })],
    ['an error that carries a status', Object.assign(new Error('the policy is down'), { statusCode: 404 })],
  ])('makes and hands out nothing, and answers one fault, when the policy fails with %s', async (_label, failure) => {
    const policy = { down: false };
    const rig = await startExportRig({ ...TABLE_RIG, principal: () => ({ role: 'investigator' }), capabilities: () => (policy.down ? failure : 'by-role') });
    const investigation = await rig.open();
    const key = rig.newKey();
    const record = exportSchema.parse((await rig.create(investigation.id, table(), key)).json());
    policy.down = true;
    const before = rig.executor.calls.length;
    const stored = await kept(rig);
    const answers = [await rig.create(investigation.id, table()), await rig.create(investigation.id, table(), key), await rig.download(record.id)];
    expect(answers.map((answer) => answer.statusCode)).toEqual([500, 500, 500]);
    for (const answer of answers) {
      expect(answer.json().error).toMatchObject({ code: 'INTERNAL_ERROR' });
      carriesNoData(answer);
    }
    expect(rig.executor.calls.length).toBe(before);
    expect(await kept(rig)).toBe(stored);
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'ready' });
    await rig.stop();
  });

  it('answers one fault to a download whichever question of the policy fails, so the failure never chooses the answer', async () => {
    const policy = { failsAt: 0, asked: 0 };
    const failure = Object.assign(new Error('the policy is down'), { statusCode: 404 });
    const rig = await startExportRig({ ...TABLE_RIG, principal: () => ({ role: 'investigator' }), capabilities: () => ((policy.asked += 1), policy.asked === policy.failsAt ? failure : 'by-role') });
    const investigation = await rig.open();
    const record = exportSchema.parse((await rig.create(investigation.id, table())).json());
    const downloadFailingAt = async (question: number) => {
      Object.assign(policy, { failsAt: question, asked: 0 });
      return (await rig.download(record.id)).statusCode;
    };
    expect(await downloadFailingAt(0)).toBe(200);
    const questions = policy.asked;
    const answers: number[] = [];
    for (let question = 1; question <= questions; question += 1) answers.push(await downloadFailingAt(question));
    expect(answers).toEqual(answers.map(() => 500));
    await rig.stop();
  });

  it('answers one fault to a read of an export\'s details when the decision on its source fails', async () => {
    const policy = { failsAt: 0, asked: 0 };
    const failure = Object.assign(new Error('the policy is down'), { statusCode: 404 });
    const rig = await startExportRig({ ...TABLE_RIG, principal: () => ({ role: 'investigator' }), capabilities: () => ((policy.asked += 1), policy.asked === policy.failsAt ? failure : 'by-role') });
    const investigation = await rig.open();
    const record = exportSchema.parse((await rig.create(investigation.id, table())).json());
    const readFailingAt = async (question: number) => {
      Object.assign(policy, { failsAt: question, asked: 0 });
      return (await rig.app.inject({ url: `/v1/exports/${record.id}` })).statusCode;
    };
    expect(await readFailingAt(0)).toBe(200);
    const questions = policy.asked;
    expect(questions).toBeGreaterThan(0);
    const answers: number[] = [];
    for (let question = 1; question <= questions; question += 1) answers.push(await readFailingAt(question));
    expect(answers).toEqual(answers.map(() => 500));
    await rig.stop();
  });

  it('is refused all the same when the refusal cannot be recorded, with nothing made or handed out', async () => {
    const person: { role: 'investigator' | 'viewer' } = { role: 'investigator' };
    const sink = { down: false };
    const rig = await startExportRig({ ...TABLE_RIG, principal: () => person, capabilities: () => 'by-role', failAudit: () => sink.down });
    const investigation = await rig.open();
    const record = exportSchema.parse((await rig.create(investigation.id, table())).json());
    person.role = 'viewer';
    sink.down = true;
    const stored = await storedBeside(rig);
    expect((await rig.create(investigation.id, table())).statusCode).toBe(403);
    expect(await storedBeside(rig)).toBe(stored);
    const keys = JSON.stringify(rig.store.exports.keys);
    const download = await rig.download(record.id);
    expect(download.statusCode).toBe(403);
    carriesNoData(download);
    expect(rig.store.exports.rows).toHaveLength(1);
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'expired', storageKey: null });
    expect(await rig.files.list()).toEqual([]);
    expect(JSON.stringify(rig.store.exports.keys)).toBe(keys);
    await rig.stop();
  });
});

describe('a figure that counts what a table or view file does not list, for a person a type is hidden from', () => {
  const restricted = () => ({
    ...TABLE_RIG,
    policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['secret'] } }),
    declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget', 'secret']), relationshipTypes: new Set(['MADE_FROM']) }),
    links: ['L-1'],
    answer: ruledAnswer,
  });
  const whole = () => ({ ...TABLE_RIG, links: ['L-1'], answer: ruledAnswer });
  const neighbours = table({ columns: ['entity', 'neighbors'], rows: [el('widget', 'W-1')], supporting: { edges: [linkRef('L-1')], loaded: [el('gadget', 'GT-1')] } });
  const aggregateRows = { kind: 'table-csv', format: 'csv', tab: 'relationships', columns: ['origin'], rows: [aggregateRef('W-1')], ends: [el('widget', 'W-1'), el('gadget', 'GT-1')] };

  it.each([
    ['restricted', restricted, ['origin'], 'unknown shown · more not yet retrieved'],
    ['restricted', restricted, ['from', 'origin'], 'unknown shown · more not yet retrieved'],
    ['restricted', restricted, ['to'], 'unknown shown · more not yet retrieved'],
    ['restricted', restricted, ['from', 'to'], '2 shown · more not yet retrieved (2 entities not yet counted)'],
    ['whole', whole, ['origin'], '2 shown · more not yet retrieved (2 entities not yet counted)'],
  ] as const)('states how many entities a relationships file shows only where its rows name them all (%s, case %#)', async (_name, options, columns, line) => {
    const rig = await startExportRig(options());
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, { ...aggregateRows, columns })).statusCode).toBe(201);
    const coverage = (await fileLines(rig)).filter((line) => line.includes('coverage:'));
    expect(coverage).toEqual([`"# coverage: ${line}"`]);
    await rig.stop();
  });

  it('names as not yet counted only the entities a table of entities lists, and none of those it was counted from', async () => {
    const rig = await startExportRig(restricted());
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, neighbours)).statusCode).toBe(201);
    const coverage = (await fileLines(rig)).filter((line) => line.includes('coverage:'));
    expect(coverage).toEqual(['"# coverage: 1 shown · more not yet retrieved (1 entity not yet counted)"']);
    await rig.stop();
  });

  it('names as not yet counted the entities a view file lists', async () => {
    const rig = await startExportRig(restricted());
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, { kind: 'view', format: 'json', entities: [el('widget', 'W-1')], aggregates: [aggregateRef('W-1')] })).statusCode).toBe(201);
    const [row] = rig.store.exports.rows;
    const file = exportFileSchema.parse(JSON.parse((await rig.files.read(row?.storageKey ?? ''))?.toString('utf8') ?? ''));
    expect(file.header.lines.filter((line) => line.startsWith('coverage:'))).toEqual(['coverage: 1 shown · more not yet retrieved (1 entity not yet counted)']);
    await rig.stop();
  });

  it.each([
    ['restricted', restricted, ['"Owner W-1","unknown"']],
    ['whole', whole, ['"Owner W-1",1']],
  ] as const)('writes the neighbours of an entity that counts one the table does not list (%s)', async (_name, options, expected) => {
    const rig = await startExportRig(options());
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, neighbours)).statusCode).toBe(201);
    expect((await fileLines(rig)).slice(7)).toEqual(expected);
    await rig.stop();
  });

  it.each([
    ['restricted', restricted, { quality: 'unknown', scope: AGGREGATE_MEMBERS_SCOPE }],
    ['whole', whole, { value: MEMBERS, quality: 'exact', scope: AGGREGATE_MEMBERS_SCOPE }],
  ] as const)('writes the members of an aggregate in a table (%s)', async (_name, options, count) => {
    const rig = await startExportRig(options());
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, aggregateRows)).statusCode).toBe(201);
    expect((await fileLines(rig)).slice(7)).toEqual([`"${aggregateOriginText(count)}"`]);
    await rig.stop();
  });

  it.each([
    ['restricted', restricted, { quality: 'unknown', scope: AGGREGATE_MEMBERS_SCOPE }],
    ['whole', whole, { value: MEMBERS, quality: 'exact', scope: AGGREGATE_MEMBERS_SCOPE }],
  ] as const)('writes the members of an aggregate in a view as JSON (%s)', async (_name, options, count) => {
    const rig = await startExportRig(options());
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, { kind: 'view', format: 'json', entities: [el('widget', 'W-1'), el('gadget', 'GT-1')], aggregates: [aggregateRef('W-1')] })).statusCode).toBe(201);
    const [row] = rig.store.exports.rows;
    const file = exportFileSchema.parse(JSON.parse((await rig.files.read(row?.storageKey ?? ''))?.toString('utf8') ?? ''));
    expect(file.relationships.map((edge) => edge.memberCount)).toEqual([count]);
    await rig.stop();
  });
});
