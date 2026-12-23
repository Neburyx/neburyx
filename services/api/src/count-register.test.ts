import { readFileSync, rmSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { createExportResponseSchema } from '@neburyx/contracts';
import { createCaptureRoute, readPack } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testSigner } from '@neburyx/ee-evidence/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { FILE_NUMBERS, PROPERTY_VALUES, RESPONSE_FIELDS, TEXT_FIGURES, type CountRow, type Proof } from './testing/count-register.js';
import { exportHeaderOf } from './exports/header.js';
import { el, exportWebRoot, linkRef, startExportRig } from './testing/export-rig.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

type Json = Readonly<Record<string, unknown>>;

const contract = JSON.parse(readFileSync(new URL('../../../packages/contracts/openapi.json', import.meta.url), 'utf8')) as { paths: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: Json }> }> }>>; components: { schemas: Record<string, Json> } };

/** A property of this name says that there is more than the answer holds, or that a list was cut. */
const SAYS_MORE = /more|next|cut|partial|trunc|bounded|complete|withheld|omitted|missing|unresolved|stopped|notpaged|unlisted|cursor|capreached/i;

/** The fields of the schemas of the successful answers, each as `<schema>.<path>`: every one, and those the register needs a row for, which are numeric or say by their name that more exists. */
function fieldsOfContract(): { readonly every: ReadonlySet<string>; readonly toRegister: readonly string[] } {
  const every = new Set<string>();
  const found = new Set<string>();
  const walk = (schema: Json, path: string, seen: ReadonlySet<string>): void => {
    const reference = schema['$ref'];
    if (typeof reference === 'string') {
      const name = reference.split('/').at(-1) ?? '';
      const target = contract.components.schemas[name];
      if (!seen.has(name) && target !== undefined) walk(target, name, new Set([...seen, name]));
      return;
    }
    for (const key of ['anyOf', 'oneOf', 'allOf', 'prefixItems']) for (const part of (schema[key] as readonly Json[] | undefined) ?? []) walk(part, key === 'prefixItems' ? `${path}[]` : path, seen);
    const types = [schema['type']].flat();
    if (types.includes('number') || types.includes('integer')) found.add(path);
    for (const [name, property] of Object.entries((schema['properties'] as Record<string, Json> | undefined) ?? {})) {
      every.add(`${path}.${name}`);
      if (SAYS_MORE.test(name)) found.add(`${path}.${name}`);
      walk(property, `${path}.${name}`, seen);
    }
    for (const [key, suffix] of [['items', '[]'], ['additionalProperties', '{}']] as const) {
      const inner = schema[key];
      if (typeof inner !== 'object' || inner === null) continue;
      every.add(`${path}${suffix}`);
      walk(inner as Json, `${path}${suffix}`, seen);
    }
  };
  for (const [url, operations] of Object.entries(contract.paths)) {
    for (const [method, operation] of Object.entries(operations)) {
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        if (!status.startsWith('2')) continue;
        for (const content of Object.values(response.content ?? {})) walk(content.schema ?? {}, `${method.toUpperCase()} ${url}`, new Set());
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
const holds = ({ file, text }: Proof): boolean => textOf(file).includes(text);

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

const HEADER_LINES: Readonly<Record<string, RegExp>> = {
  '# coverage: N shown': /^# coverage: [\d,]+ shown · /,
  '# masking: N critical fields masked': /^# masking: (\d+ critical fields masked|on · 0 fields masked)$/,
  '# exported time: T': /^# exported time: /,
  'table: N rows': /^# .*\d+ rows?\b/,
};
const linesOf = (text: string): readonly string[] => text.split(/\r?\n/).map((line) => line.replace(/^\uFEFF/, '').replace(/^"(# .*)"$/, '$1'));

/** The registered numbers of a file that neither the produced files, the manifest of the contract nor the header of an export hold any more. */
function staleFileFields(fields: readonly string[], seen: ReadonlySet<string>, lines: readonly string[], manifest: ReadonlySet<string>): readonly string[] {
  return fields.filter((field) => {
    const pattern = HEADER_LINES[field];
    if (pattern !== undefined) return !lines.some((line) => pattern.test(line));
    if (field.startsWith('column:')) return !lines.some((line) => !line.startsWith('# ') && line.includes(`"${field.slice('column:'.length)}"`));
    return !seen.has(field) && !(field.startsWith('manifest.json:') && manifest.has(`EvidencePackSummary.manifest.${field.slice('manifest.json:'.length)}`));
  });
}

const PLAIN_COLUMNS: ReadonlySet<string> = new Set(['type', 'id', 'title', 'entity', 'from_type', 'from_id', 'to_type', 'to_id', 'kind', 'member_count_quality', 'member_count']);

/** The header lines with a figure that no row names, and the columns that are neither a plain one, a registered one nor a property of the mapping. */
function csvProblems(text: string, properties: ReadonlySet<string>): readonly string[] {
  const lines = linesOf(text);
  const figures = lines.filter((line) => line.startsWith('# ') && /\d/.test(line) && !/^# source: /.test(line));
  const unnamed = figures.filter((line) => !Object.entries(HEADER_LINES).some(([field, pattern]) => FILE_FIELDS.includes(field) && pattern.test(line)));
  const columns = (lines.find((line) => line !== '' && !line.startsWith('# ')) ?? '').split(',').map((column) => column.replaceAll('"', ''));
  return [...unnamed, ...columns.filter((column) => !PLAIN_COLUMNS.has(column.toLowerCase()) && !properties.has(column))];
}

describe('the register of numbers in responses', () => {
  it('has one row for every numeric field of the contract and every field that says more exists, and no row for a field that is gone', () => {
    expect(problemsOf(fieldsOfContract().toRegister, RESPONSE_FIELDS)).toEqual({ unregistered: [], twice: [], stale: [] });
  });

  it('names for every count code and a test that are there', () => {
    const counted = [...RESPONSE_FIELDS, ...PROPERTY_VALUES, ...FILE_NUMBERS, ...TEXT_FIGURES].flatMap((row) => (row.counted ? [row] : []));
    expect(counted.length).toBeGreaterThan(0);
    expect(counted.flatMap((row) => [row.by, row.test]).filter((proof) => !holds(proof))).toEqual([]);
    for (const row of TEXT_FIGURES) expect(row.counted && textOf(row.by.file).includes(`function ${row.fields[0] ?? ''}`), row.fields[0]).toBe(true);
  });

  it('fails on a field with no row and on a row whose field or symbol is gone', () => {
    const rows: CountRow[] = [{ counted: false, reason: 'a version', fields: ['A.version', 'A.gone'] }];
    expect(problemsOf(['A.version', 'A.newCount'], rows)).toEqual({ unregistered: ['A.newCount'], twice: [], stale: ['A.gone'] });
    expect(holds({ file: 'graph/coverage-service.ts', text: 'aFunctionThatWasRenamed' })).toBe(false);
    expect(staleFileFields(['manifest.json:counts.gone', '# coverage: N shown', 'column:gone_count'], new Set(), [], new Set())).toEqual(['manifest.json:counts.gone', '# coverage: N shown', 'column:gone_count']);
    expect(csvProblems('"# hidden: 4 left out"\r\n"type","degree_total"\r\n', new Set())).toEqual(['# hidden: 4 left out', 'degree_total']);
  });

  it('has a row for every number of a produced evidence capture and export file, and no row for one that is gone', async () => {
    const store = createStubEvidencePackStore();
    const capture = createCaptureRoute({ current: () => ({ ready: true, store, signer: testSigner }), audit: () => ({ record: () => Promise.resolve() }) });
    const rig = await startExportRig({ links: ['L-1'], widgetMapping: { filterable: ['riskScore'] }, widgetProps: () => ({ riskScore: 7 }), extension: { name: 'evidence', routeGroups: [{ routes: [capture] }] } });
    const investigation = await rig.open();
    const body = { entities: [el('widget', 'W-1'), el('widget', 'W-2')], edges: [linkRef('L-1')] };
    const captured = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { 'content-type': 'application/json', 'idempotency-key': 'capture-key-00000001-abc' }, payload: JSON.stringify(body) });
    expect(captured.statusCode, captured.body).toBe(201);
    const pack = readPack((await store.read((captured.json() as { packId: string }).packId))?.bytes ?? new Uint8Array());
    const paths = pack.files
      .filter((file) => file.name.endsWith('.json') || file.name.endsWith('.jsonl'))
      .flatMap((file) => Buffer.from(file.bytes).toString('utf8').split('\n').filter((line) => line !== '').flatMap((line) => pathsOf(JSON.parse(line), `${file.name}:`)));
    const numbers = paths.flatMap(([path, value]) => (typeof value === 'number' ? [path] : []));
    expect(numbers).toContain('manifest.json:counts.nodes');
    expect([...new Set(numbers.map(fileRowOf))].filter((path) => !FILE_FIELDS.includes(path))).toEqual([]);

    const properties = new Set(['widgetId', 'ownerName', 'riskScore', 'linkId']);
    const table = { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', 'property:riskScore'], rows: [el('widget', 'W-1')] };
    const lines = [...exportHeaderOf({ source: 'demo', exportedAt: new Date(0), shown: 1, notRetrieved: { quality: 'exact', value: 1, scope: 'not yet retrieved' }, uncounted: 0, maskedFields: 1, requested: true, omitted: false }).lines.map((line) => `# ${line}`)];
    for (const request of [{ kind: 'view', format: 'csv', ...body }, table]) {
      const response = await rig.create(investigation.id, request as never);
      expect(response.statusCode, response.body).toBeLessThan(300);
      const made = createExportResponseSchema.parse(response.json());
      if (!('id' in made)) throw new Error('the export left no file');
      const bytes = (await rig.download(made.id)).rawPayload;
      for (const file of request.kind === 'view' ? entriesOf(bytes) : [bytes.toString('utf8')]) {
        expect(csvProblems(file, properties)).toEqual([]);
        lines.push(...linesOf(file));
      }
    }
    expect(staleFileFields(FILE_NUMBERS.flatMap((row) => row.fields), new Set(paths.map(([path]) => path)), lines, fieldsOfContract().every)).toEqual([]);
    await rig.stop();
  });
});
