import { readFileSync, rmSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { createExportResponseSchema } from '@neburyx/contracts';
import { createCaptureRoute, readPack } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testSigner } from '@neburyx/ee-evidence/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FILE_NUMBERS, PROPERTY_VALUES, RESPONSE_FIELDS, TEXT_FIGURES, type CountRow, type Proof } from './testing/count-register.js';
import { exportHeaderOf } from './exports/header.js';
import type { ExecuteCall, ExecuteOutcome } from './gate/executor.js';
import { AGGREGATE_SAMPLE_ID, AGGREGATE_SUMMARY_ID } from './gate/templates/aggregate-evidence.js';
import { aggregateRef, aggregateSampleRow, el, endIdsOf, exportWebRoot, linkRef, startExportRig } from './testing/export-rig.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const jsonSchema = z.record(z.string(), z.unknown());
type Json = z.infer<typeof jsonSchema>;

const responsesSchema = z.record(z.string(), z.object({ content: z.record(z.string(), z.object({ schema: jsonSchema.optional() })).optional() }));
const contractSchema = z.object({ paths: z.record(z.string(), z.record(z.string(), z.object({ responses: responsesSchema.optional() }))), components: z.object({ schemas: z.record(z.string(), jsonSchema) }) });
const contract = contractSchema.parse(JSON.parse(readFileSync(new URL('../../../packages/contracts/openapi.json', import.meta.url), 'utf8')));

/** A property of this name says that there is more than the answer holds, that a list was cut, or that something was left out of it. A field that says so under another name is not found. */
const SAYS_MORE = /more|next|cut|partial|trunc|bounded|complete|withheld|omitted|missing|unresolved|stopped|notpaged|unlisted|cursor|capreached|notread|notrun|notshown|notreached|notcompared|notcopied|uncounted|absent|skipped|dropped|unreferenced|earlier|failures|disabled|unreadable|hidden|capped/i;

/** The fields of the schemas of the answers, errors included, each as `<schema>.<path>`: every one, and those the register needs a row for, which are numeric or say by their name that more exists. */
function fieldsOfContract(): { readonly every: ReadonlySet<string>; readonly toRegister: readonly string[] } {
  const every = new Set<string>();
  const found = new Set<string>();
  // a field of a component is named by the component, so one walk of it names them all
  const walked = new Set<string>();
  const walk = (schema: Json, path: string): void => {
    const reference = schema['$ref'];
    if (typeof reference === 'string') {
      const name = reference.split('/').at(-1) ?? '';
      const target = contract.components.schemas[name];
      if (!walked.has(name) && target !== undefined) {
        walked.add(name);
        walk(target, name);
      }
      return;
    }
    for (const key of ['anyOf', 'oneOf', 'allOf', 'prefixItems']) for (const part of z.array(jsonSchema).optional().parse(schema[key]) ?? []) walk(part, key === 'prefixItems' ? `${path}[]` : path);
    const types = [schema['type']].flat();
    if (types.includes('number') || types.includes('integer')) found.add(path);
    for (const [name, property] of Object.entries(z.record(z.string(), jsonSchema).optional().parse(schema['properties']) ?? {})) {
      every.add(`${path}.${name}`);
      if (SAYS_MORE.test(name)) found.add(`${path}.${name}`);
      walk(property, `${path}.${name}`);
    }
    for (const [key, suffix] of [['items', '[]'], ['additionalProperties', '{}']] as const) {
      const inner = jsonSchema.safeParse(schema[key]);
      if (!inner.success) continue;
      every.add(`${path}${suffix}`);
      walk(inner.data, `${path}${suffix}`);
    }
  };
  for (const [url, operations] of Object.entries(contract.paths)) {
    for (const [method, operation] of Object.entries(operations)) {
      for (const response of Object.values(operation.responses ?? {})) {
        for (const content of Object.values(response.content ?? {})) walk(content.schema ?? {}, `${method.toUpperCase()} ${url}`);
      }
    }
  }
  return { every, toRegister: [...found].sort() };
}

/** The fields with no row or more than one, and the rows' fields that are no field. */
function problemsOf(fields: readonly string[], rows: readonly CountRow[]): { readonly unregistered: readonly string[]; readonly twice: readonly string[]; readonly stale: readonly string[] } {
  const listed = rows.flatMap((row) => row.fields);
  return {
    unregistered: fields.filter((field) => !listed.includes(field)),
    twice: listed.filter((field, index) => listed.indexOf(field) !== index),
    stale: listed.filter((field) => !fields.includes(field)),
  };
}

const textOf = (file: string): string => readFileSync(new URL(file.startsWith('ee/') ? `../../../${file}` : `./${file}`, import.meta.url), 'utf8');
/** True when the source declares the name as a function, a constant, a class or a type: a comment, a call and a property are not declarations. */
const declaresSymbol = (source: string, name: string): boolean => new RegExp(`^\\s*(?:export\\s+)?(?:async\\s+)?(?:function|const|class|interface|type)\\s+${name}\\b`, 'm').test(source.replace(/\/\*[\s\S]*?\*\//g, ''));
const holds = ({ file, text }: Proof): boolean => declaresSymbol(textOf(file), text);

/** True when the source declares a test whose title holds the text: the title follows `it(` or the cases of an `it.each`, never a `describe`. */
function declaresTest(source: string, title: string): boolean {
  const lines = source.split('\n');
  return lines.some((line, index) => {
    const at = line.indexOf(title);
    if (at < 0 || !/['"`][^'"`]*$/.test(line.slice(0, at))) return false;
    if (/^\s*it(?:\.each)?(?:<.*>)?\(/.test(line)) return true;
    // the closing line of the cases of an `it.each` written over several lines
    const indent = /^(\s*)\]/.exec(line)?.[1];
    if (indent === undefined) return false;
    const opening = lines.slice(0, index).findLast((each) => each.startsWith(indent) && /^\s*(?:it|describe)\b/.test(each));
    return opening !== undefined && /^\s*it\.each/.test(opening);
  });
}

const testsOf = (test: Proof | readonly Proof[]): readonly Proof[] => ('file' in test ? [test] : test);

/** Every path of a parsed file with what stands there, list positions left out of the path. */
function pathsOf(value: unknown, path: string): readonly (readonly [string, unknown])[] {
  if (Array.isArray(value)) return [[path, value], ...value.flatMap((entry) => pathsOf(entry, `${path}[]`))];
  if (typeof value !== 'object' || value === null) return [[path, value]];
  return [[path, value], ...Object.entries(value).flatMap(([key, entry]) => pathsOf(entry, path.endsWith(':') ? `${path}${key}` : `${path}.${key}`))];
}

/** The file of a pack a number stands in, under the row that covers it. A property value of an element is a source value, and every number of a query's parameters is what the read asked for. */
function fileRowOf(path: string): string {
  if (path.startsWith('queries.jsonl:params.')) return 'queries.jsonl:params';
  return /^elements\.jsonl:element\.properties\[\]\.value/.test(path) ? 'every other property value' : path;
}

const FILE_FIELDS = [...FILE_NUMBERS, ...PROPERTY_VALUES].flatMap((row) => row.fields);

/** The entries of a ZIP, each as text. */
function entriesOf(bytes: Buffer): readonly string[] {
  const texts: string[] = [];
  for (let at = 0; bytes.readUInt32LE(at) === 0x04034b50; ) {
    const [method, size, names, extras] = [bytes.readUInt16LE(at + 8), bytes.readUInt32LE(at + 18), bytes.readUInt16LE(at + 26), bytes.readUInt16LE(at + 28)];
    const start = at + 30 + names + extras;
    const body = bytes.subarray(start, start + size);
    texts.push((method === 0 ? body : inflateRawSync(body)).toString('utf8'));
    at = start + size;
  }
  return texts;
}

/** Each figure of the header of an export, by the row that names it. */
const HEADER_FIGURES: Readonly<Record<string, RegExp>> = {
  '# coverage: N shown': /^# coverage: [\d,]+ shown /,
  '# coverage: N not yet retrieved': /^# coverage: .* (?:[\d,]+|more) not yet retrieved/,
  '# coverage: N entities not yet counted': /^# coverage: .*[\d,]+ entit(?:y|ies) not yet counted\)$/,
  '# masking: N critical fields masked': /^# masking: (\d+ critical fields masked|on · 0 fields masked)$/,
  '# exported time: T': /^# exported time: /,
  'table: N rows': /^# table: .*[\d,]+ rows?$/,
};

const COUNTED = '[\\d,]+';
const UNCOUNTED = `${COUNTED} entit(?:y|ies) not yet counted`;
const RETRIEVED = `(?:more not yet retrieved(?: \\(${UNCOUNTED}\\))?|${COUNTED} not yet retrieved \\(exact\\)|~${COUNTED} not yet retrieved \\(estimated\\)|≥ ${COUNTED} not yet retrieved \\(lower bound(?: · ${UNCOUNTED})?\\))`;

/** A whole header line that may hold figures, with the rows that name them: a line that says more than these is a figure nobody has registered. */
const HEADER_LINES: readonly (readonly [RegExp, readonly string[]])[] = [
  [new RegExp(`^# coverage: ${COUNTED} shown · ${RETRIEVED}$`), ['# coverage: N shown', '# coverage: N not yet retrieved', '# coverage: N entities not yet counted']],
  [/^# masking: (?:\d+ critical fields masked|on · 0 fields masked)$/, ['# masking: N critical fields masked']],
  [/^# exported time: \d{1,2} \w{3} \d{4}, \d\d:\d\d:\d\d UTC$/, ['# exported time: T']],
  [/^# table: [A-Za-z ]+ · [\d,]+ rows?$/, ['table: N rows']],
];
const linesOf = (text: string): readonly string[] => text.split(/\r?\n/).map((line) => line.replace(/^\uFEFF/, '').replace(/^"(# .*)"$/, '$1'));

/** The registered numbers of a file that neither the produced files, the manifest of the contract nor the header of an export hold any more. */
function staleFileFields(fields: readonly string[], seen: ReadonlySet<string>, lines: readonly string[], manifest: ReadonlySet<string>): readonly string[] {
  return fields.filter((field) => {
    const pattern = HEADER_FIGURES[field];
    if (pattern !== undefined) return !lines.some((line) => pattern.test(line));
    if (field.startsWith('column:')) return !lines.some((line) => !line.startsWith('# ') && line.includes(`"${field.slice('column:'.length)}"`));
    return !seen.has(field) && !(field.startsWith('manifest.json:') && manifest.has(`EvidencePackSummary.manifest.${field.slice('manifest.json:'.length)}`));
  });
}

const PLAIN_COLUMNS: ReadonlySet<string> = new Set(['type', 'id', 'title', 'entity', 'from_type', 'from_id', 'to_type', 'to_id', 'kind', 'member_count_quality', 'relationship', 'from', 'to']);

/** The header lines with a figure that no row names, and the columns that are neither a plain one, a registered one nor a property of the mapping. */
function csvProblems(text: string, properties: ReadonlySet<string>, registered: readonly string[] = FILE_FIELDS): readonly string[] {
  const lines = linesOf(text);
  const figures = lines.filter((line) => line.startsWith('# ') && /\d/.test(line) && !/^# source: /.test(line));
  const unnamed = figures.filter((line) => !HEADER_LINES.some(([pattern, rows]) => rows.every((row) => registered.includes(row)) && pattern.test(line)));
  const columns = (lines.find((line) => line !== '' && !line.startsWith('# ')) ?? '').split(',').map((column) => column.replaceAll('"', ''));
  return [...unnamed, ...columns.filter((column) => !PLAIN_COLUMNS.has(column.toLowerCase()) && !properties.has(column) && !registered.includes(`column:${column}`))];
}

describe('the register of numbers in responses', () => {
  it('has one row for every numeric field of the contract and every field that says more exists, and no row for a field that is gone', () => {
    expect(problemsOf(fieldsOfContract().toRegister, RESPONSE_FIELDS)).toEqual({ unregistered: [], twice: [], stale: [] });
  });

  it('reads the fields of error answers and the fields that say something was left out under their own names', () => {
    expect(fieldsOfContract().toRegister).toEqual(expect.arrayContaining(['ErrorResponse.error.details.retained', 'ErrorResponse.error.details.requested', 'AgentRunStatusResponse.notRead', 'AgentRunResultResponse.notRead']));
  });

  it('names for every count code and a test that are there', () => {
    const counted = [...RESPONSE_FIELDS, ...PROPERTY_VALUES, ...FILE_NUMBERS, ...TEXT_FIGURES].flatMap((row) => (row.counted ? [row] : []));
    expect(counted.length).toBeGreaterThan(0);
    expect(counted.map((row) => row.by).filter((proof) => !holds(proof))).toEqual([]);
    expect(counted.flatMap((row) => testsOf(row.test)).filter(({ file, text }) => !declaresTest(textOf(file), text))).toEqual([]);
    for (const row of TEXT_FIGURES) expect(row.counted && declaresSymbol(textOf(row.by.file), row.fields[0] ?? ''), row.fields[0]).toBe(true);
  });

  it('fails on a field with no row and on a row whose field or symbol is gone', () => {
    const rows: CountRow[] = [{ counted: false, reason: 'a version', fields: ['A.version', 'A.gone'] }];
    expect(problemsOf(['A.version', 'A.newCount'], rows)).toEqual({ unregistered: ['A.newCount'], twice: [], stale: ['A.gone'] });
    expect(holds({ file: 'graph/coverage-service.ts', text: 'aFunctionThatWasRenamed' })).toBe(false);
    const commented = ['// function gone() {}', '/*', 'const gone = 1;', '*/', 'gone();', '  gone: 1,', '  gone(value);', 'const kept = gone;', 'export function still(): void {}'].join('\n');
    expect([declaresSymbol(commented, 'gone'), declaresSymbol(commented, 'still')]).toEqual([false, true]);
    const source = ["describe('a group title', () => {", "  it('a test title', () => {});", "  it.each([1])('a case title %s', () => {});", '  it.each([', '    [2],', "  ])('a title after its cases', () => {});", '  describe.each([', '    [3],', "  ])('a group after its cases', () => {});", '});'].join('\n');
    expect(['a test title', 'a case title', 'a title after its cases', 'a group title', 'a group after its cases', 'gone'].map((title) => declaresTest(source, title))).toEqual([true, true, true, false, false, false]);
    expect(staleFileFields(['manifest.json:counts.gone', '# coverage: N shown', 'column:gone_count'], new Set(), [], new Set())).toEqual(['manifest.json:counts.gone', '# coverage: N shown', 'column:gone_count']);
    expect(csvProblems('"# hidden: 4 left out"\r\n"type","degree_total"\r\n', new Set())).toEqual(['# hidden: 4 left out', 'degree_total']);
    const longer = '# coverage: 2 shown · more not yet retrieved · 4 more are hidden';
    expect(csvProblems(`"${longer}"\r\n"type"\r\n`, new Set())).toEqual([longer]);
    expect(csvProblems('"type","member_count"\r\n', new Set())).toEqual([]);
    expect(csvProblems('"type","member_count"\r\n', new Set(), FILE_FIELDS.filter((field) => field !== 'column:member_count'))).toEqual(['member_count']);
    const coverage = '# coverage: 2 shown · 1 not yet retrieved (exact)';
    expect(csvProblems(`"${coverage}"\r\n"type"\r\n`, new Set(), FILE_FIELDS.filter((field) => field !== '# coverage: N not yet retrieved'))).toEqual([coverage]);
  });

  it('has a row for every number of a produced evidence capture and export file, and no row for one that is gone', async () => {
    const store = createStubEvidencePackStore();
    const capture = createCaptureRoute({ current: () => ({ ready: true, store, signer: testSigner }), audit: () => ({ record: () => Promise.resolve() }) });
    const members = (call: ExecuteCall): ExecuteOutcome | undefined => {
      const [from = '', to = ''] = endIdsOf(call);
      if (call.templateId === AGGREGATE_SAMPLE_ID) return { status: 'rows', rows: [aggregateSampleRow(from, to)] };
      if (call.templateId === AGGREGATE_SUMMARY_ID) return { status: 'rows', rows: [{ members: 4, first: { $type: 'dateTime', value: '2026-10-03T12:00:00Z' }, last: { $type: 'dateTime', value: '2026-10-03T12:00:00Z' } }] };
      return undefined;
    };
    const rig = await startExportRig({ links: ['L-1'], widgetMapping: { filterable: ['riskScore'] }, widgetProps: () => ({ riskScore: 7 }), answer: members, extension: { name: 'evidence', routeGroups: [{ routes: [capture] }] } });
    const investigation = await rig.open();
    const body = { entities: [el('widget', 'W-1'), el('widget', 'W-2')], edges: [linkRef('L-1')] };
    const captured = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { 'content-type': 'application/json', 'idempotency-key': 'capture-key-00000001-abc' }, payload: JSON.stringify(body) });
    expect(captured.statusCode, captured.body).toBe(201);
    const pack = readPack((await store.read(z.object({ packId: z.string() }).parse(captured.json()).packId))?.bytes ?? new Uint8Array());
    const paths = pack.files
      .filter((file) => file.name.endsWith('.json') || file.name.endsWith('.jsonl'))
      .flatMap((file) => Buffer.from(file.bytes).toString('utf8').split('\n').filter((line) => line !== '').flatMap((line) => pathsOf(JSON.parse(line), `${file.name}:`)));
    const numbers = paths.flatMap(([path, value]) => (typeof value === 'number' ? [path] : []));
    expect(numbers).toContain('manifest.json:counts.nodes');
    expect([...new Set(numbers.map(fileRowOf))].filter((path) => !FILE_FIELDS.includes(path))).toEqual([]);

    const properties = new Set(['widgetId', 'ownerName', 'riskScore', 'linkId']);
    const table = { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', 'property:riskScore'], rows: [el('widget', 'W-1')] };
    const lines = [...exportHeaderOf({ source: 'demo', exportedAt: new Date(0), shown: 1, notRetrieved: { quality: 'lowerBound', value: 1, scope: 'not yet retrieved' }, uncounted: 2, maskedFields: 1, requested: true, omitted: false }).lines.map((line) => `# ${line}`)];
    const view = { kind: 'view', ...body, aggregates: [aggregateRef('W-1')] };
    const relationships = { kind: 'table-csv', format: 'csv', tab: 'relationships', columns: ['relationship', 'from', 'to'], rows: [aggregateRef('W-1')], ends: [el('widget', 'W-1'), el('gadget', 'GT-1')] };
    for (const request of [{ ...view, format: 'csv' }, table, relationships]) {
      const response = await rig.create(investigation.id, request);
      expect(response.statusCode, response.body).toBeLessThan(300);
      const made = createExportResponseSchema.parse(response.json());
      if (!('id' in made)) throw new Error('the export left no file');
      const bytes = (await rig.download(made.id)).rawPayload;
      for (const file of request.kind === 'view' ? entriesOf(bytes) : [bytes.toString('utf8')]) {
        expect(csvProblems(file, properties)).toEqual([]);
        lines.push(...linesOf(file));
      }
    }
    const asJson = await rig.create(investigation.id, { ...view, format: 'json' });
    expect(asJson.statusCode, asJson.body).toBeLessThan(300);
    const file = createExportResponseSchema.parse(asJson.json());
    if (!('id' in file)) throw new Error('the export left no file');
    const written = pathsOf(JSON.parse((await rig.download(file.id)).rawPayload.toString('utf8')), 'ExportFile:').map(([path, value]) => [path.replace('ExportFile:', 'ExportFile.').replace('ExportFile..', 'ExportFile.'), value] as const);
    const figures = [...new Set(written.flatMap(([path, value]) => (typeof value === 'number' ? [path] : [])))];
    expect(figures).toEqual(expect.arrayContaining(['ExportFile.header.coverage.shown', 'ExportFile.relationships[].memberCount.value']));
    const registered = [...RESPONSE_FIELDS.flatMap((row) => row.fields), ...PROPERTY_VALUES.flatMap((row) => row.fields)];
    expect(figures.filter((path) => !registered.includes(path) && !/\.properties\[\]\.value/.test(path))).toEqual([]);

    expect(staleFileFields(FILE_NUMBERS.flatMap((row) => row.fields), new Set(paths.map(([path]) => path)), lines, fieldsOfContract().every)).toEqual([]);
    await rig.stop();
  });
});
