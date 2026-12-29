import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { AGGREGATE_SAMPLE_ID, AGGREGATE_SUMMARY_ID } from '../gate/templates/aggregate-evidence.js';
import { DERIVED_EDGE_SUPPORT_ID } from '../gate/templates/derived-edge-support.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { aggregateRef, aggregateSampleRow, derivedRef, el, endIdsOf, exportWebRoot, linkRef, SAME_GADGET_RULE, sameGadgetChain, startExportRig, type ExportRig, type ExportRigOptions } from '../testing/export-rig.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const MEMBERS = 4;
const OBSERVED = { $type: 'dateTime', value: '2026-10-03T12:00:00Z' };

/** Every aggregate has its two ends and `MEMBERS` members, and every rule-derived relationship one chain through a gadget. */
const answer = (call: ExecuteCall): ExecuteOutcome | undefined => {
  const [from = '', to = ''] = endIdsOf(call);
  if (call.templateId === AGGREGATE_SAMPLE_ID) return { status: 'rows', rows: [aggregateSampleRow(from, to)] };
  if (call.templateId === AGGREGATE_SUMMARY_ID) return { status: 'rows', rows: [{ members: MEMBERS, first: OBSERVED, last: OBSERVED }] };
  if (call.templateId === DERIVED_EDGE_SUPPORT_ID) return { status: 'rows', rows: [sameGadgetChain(from, to)] };
  return undefined;
};

const RIG: ExportRigOptions = { derived: [SAME_GADGET_RULE], links: ['L-1'], answer };

async function made(rig: ExportRig, body: unknown) {
  const investigation = await rig.open();
  const response = await rig.create(investigation.id, body);
  expect(response.statusCode, response.body).toBe(201);
  const [row] = rig.store.exports.rows;
  const bytes = await rig.files.read(row?.storageKey ?? '');
  return { row, record: exportSchema.parse(response.json()), bytes: bytes ?? Buffer.alloc(0) };
}

describe('what the row of an export keeps of the relationships in its file', () => {
  it('keeps the supporting relationships a JSON export writes for a rule-derived one, with no value', async () => {
    const rig = await startExportRig(RIG);
    const { row, bytes } = await made(rig, { kind: 'view', format: 'json', entities: [el('widget', 'W-1'), el('widget', 'W-2')], edges: [], derived: [derivedRef('same-gadget', 'W-1', 'W-2')] });
    const supports = [linkRef('W-1-GT-1'), linkRef('W-2-GT-1')];
    for (const support of supports) expect(bytes.toString('utf8')).toContain(support.stableId);
    expect(row?.heldReferences).toEqual({ entities: [el('widget', 'W-1'), el('widget', 'W-2')], relationships: [derivedRef('same-gadget', 'W-1', 'W-2'), ...supports] });
    expect(JSON.stringify(row?.heldReferences)).not.toContain('Ana Silva');
    await rig.stop();
  });

  it('keeps an aggregated relationship of a view and both of its ends', async () => {
    const rig = await startExportRig(RIG);
    const { row } = await made(rig, { kind: 'view', format: 'json', entities: [el('widget', 'W-1'), el('gadget', 'GT-1')], edges: [], aggregates: [aggregateRef('W-1')] });
    expect(row?.heldReferences).toEqual({ entities: [el('widget', 'W-1'), el('gadget', 'GT-1')], relationships: [aggregateRef('W-1')] });
    expect(JSON.stringify(row?.heldReferences)).not.toContain('Ana Silva');
    await rig.stop();
  });

  it('keeps the relationships a table of relationships lists, stored and aggregated, and their ends', async () => {
    const rig = await startExportRig(RIG);
    const rows = [linkRef('L-1'), aggregateRef('W-1')];
    const { row } = await made(rig, { kind: 'table-csv', format: 'csv', tab: 'relationships', columns: ['origin'], rows, ends: [el('widget', 'W-1'), el('gadget', 'GT-1')] });
    expect(row?.heldReferences).toEqual({ entities: [el('widget', 'W-1'), el('gadget', 'GT-1')], relationships: rows });
    expect(JSON.stringify(row?.heldReferences)).not.toContain('Ana Silva');
    await rig.stop();
  });
});

function relationshipLines(zip: Buffer): readonly string[] {
  const folder = mkdtempSync(join(tmpdir(), 'nbx-counts-zip-'));
  writeFileSync(join(folder, 'x.zip'), zip);
  const text = execFileSync('unzip', ['-p', join(folder, 'x.zip'), 'relationships.csv'], { encoding: 'utf8' });
  rmSync(folder, { recursive: true, force: true });
  return text.split('\r\n').filter((line) => line.length > 0);
}

/** The cell of one column of the only relationship of the file, without its quotes. */
function cellsOfTheRelationship(lines: readonly string[]): Readonly<Record<string, string>> {
  const at = lines.findIndex((line) => line.includes('member_count'));
  const cells = (line: string) => line.split(',').map((cell) => cell.replace(/^"|"$/g, ''));
  const names = cells(lines[at] ?? '');
  const rows = lines.slice(at + 1);
  expect(rows).toHaveLength(1);
  return Object.fromEntries(cells(rows[0] ?? '').map((cell, index) => [names[index] ?? '', cell]));
}

describe('the member count of an aggregated relationship in a CSV export of a view', () => {
  const view = { kind: 'view', format: 'csv', entities: [el('widget', 'W-1'), el('gadget', 'GT-1')], edges: [], aggregates: [aggregateRef('W-1')] };

  it('is written as unknown for a person a type is hidden from, and as counted for a person nothing is hidden from', async () => {
    const whole = await startExportRig(RIG);
    const restricted = await startExportRig({
      ...RIG,
      policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['secret'] } }),
      declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget', 'secret']), relationshipTypes: new Set(['MADE_FROM']) }),
    });
    const [counted, hidden] = [await made(whole, view), await made(restricted, view)];
    expect(cellsOfTheRelationship(relationshipLines(counted.bytes))).toMatchObject({ kind: 'aggregate', member_count: String(MEMBERS), member_count_quality: 'exact' });
    expect(cellsOfTheRelationship(relationshipLines(hidden.bytes))).toMatchObject({ kind: 'aggregate', member_count: '', member_count_quality: 'unknown' });
    // the count was read: it is the file that leaves it out
    expect(restricted.executor.calls.map((call) => call.templateId)).toContain(AGGREGATE_SUMMARY_ID);
    expect(restricted.store.exports.rows).toHaveLength(1);
    await whole.stop();
    await restricted.stop();
  });
});
