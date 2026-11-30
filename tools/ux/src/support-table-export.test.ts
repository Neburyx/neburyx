import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { edgeSchema, nodeSchema, sourceProfileSchema, type GraphEdge, type GraphNode, type TableExportRequest } from '@neburyx/contracts';
import { createServed } from './support-served.ts';
import { tableFileOf } from './support-table-export.ts';

const profile = sourceProfileSchema.parse(JSON.parse(readFileSync(new URL('../fixtures/profile.json', import.meta.url), 'utf8')));
const [type = 'account'] = profile.entityTypes.map((entry) => entry.type);
const AT = new Date('2026-11-10T10:15:00.000Z');

const node = (stableId: string, title: string): GraphNode => nodeSchema.parse({ ref: { sourceId: profile.sourceId, entityType: type, stableId }, display: { title, type }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const edge = (stableId: string, from: GraphNode, to: GraphNode): GraphEdge => edgeSchema.parse({ ref: { sourceId: profile.sourceId, type: 'LINKS', from: type, to: type, stableId }, from: from.ref, to: to.ref, type: 'LINKS', direction: 'from-to', semantics: 'stored', properties: [], evidenceRefs: [], qualityFlags: [] });
const lines = (text: string): string[] => text.replace(/^﻿/, '').trimEnd().split('\r\n');

describe('the support server table file', () => {
  const a = node('A-1', 'First');
  const b = node('A-2', '=SUM(1)');
  const link = edge('L-1', a, b);

  it('lists the entities in the order the request names them, under the header, a hostile title guarded', () => {
    const served = createServed();
    served.added(false, [a, b], [link]);
    const request: TableExportRequest = { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity'], rows: [b.ref, a.ref] };
    const file = tableFileOf(request, profile, 'Source A', served, AT);
    expect(file.ok && lines(file.text).slice(-4)).toEqual(['"# table: Entities · 2 rows"', '"Entity"', `"'=SUM(1)"`, '"First"']);
  });

  it('keeps the first answer of an item a later run names again, and takes a read again', () => {
    const served = createServed();
    served.added(false, [a]);
    served.added(false, [node('A-1', 'Later')]);
    expect(served.node(false, a.ref)?.display.title).toBe('First');
    served.reread(false, [node('A-1', 'Read again')]);
    expect(served.node(false, a.ref)?.display.title).toBe('Read again');
    expect(served.node(true, a.ref)).toBeUndefined();
  });

  it('refuses a row it never answered, or one answered only without the mask the request asks for', () => {
    const served = createServed();
    served.added(false, [a]);
    expect(tableFileOf({ kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity'], rows: [a.ref, b.ref] }, profile, 's', served, AT)).toEqual({ ok: false });
    expect(tableFileOf({ kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity'], rows: [a.ref], mask: true }, profile, 's', served, AT)).toEqual({ ok: false });
  });

  it('names a relationship row by its ends as answered', () => {
    const served = createServed();
    served.added(false, [a, b], [link]);
    const file = tableFileOf({ kind: 'table-csv', format: 'csv', tab: 'relationships', columns: ['from', 'to'], rows: [link.ref], ends: [a.ref, b.ref] }, profile, 's', served, AT);
    expect(file.ok && lines(file.text).slice(-1)).toEqual([`"First","'=SUM(1)"`]);
  });
});
