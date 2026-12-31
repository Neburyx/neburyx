import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { communityDecision, exportFileSchema, exportSchema, type CaseSummarizer, type CaseSummaryExportInput, type GraphNode } from '@neburyx/contracts';
import { renderForExport, sealToken } from '@neburyx/ee-ask';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it } from 'vitest';
import { sourceVersionOf } from '../identity/source-decision.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { changingRule } from '../testing/changing-rule.js';
import { principalFixture } from '../testing/principal-fixture.js';
import { wholeViewsOf } from '../testing/source-access.js';
import type { SwitchLook } from '../settings/switches.js';
import { createExportService } from './export-service.js';
import type { ShownReader } from './shown-reader.js';
import { el, exportMapping, exportWebRoot, startExportRig, type ExportRig } from '../testing/export-rig.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const keys = { current: { kid: 'abcd1234', bytes: Buffer.alloc(32, 9) } };
const W1 = el('widget', 'W-1');
const W2 = el('widget', 'W-2');
const ME = LOCAL_IDENTITY.principal.id;
const RUN = '0192f000-0000-7000-8000-0000000000aa';

/** The real renderer of the extension with a sealing key of the test's own. */
const summarizer = (options: { readonly available?: boolean } = {}): CaseSummarizer => ({
  maxElements: 300,
  availability: () => (options.available === false ? { available: false, reason: 'off' } : { available: true }),
  summarize: async () => ({ status: 'timeLimit', calls: 1 }),
  renderForExport: (input: CaseSummaryExportInput) => renderForExport(keys, input, Date.now()),
});

function tokenOf(investigationId: string, over: { readonly now?: number; readonly policyVersion?: string; readonly generatedBy?: string; readonly sentences?: { text: string; cites: string[] }[] } = {}): string {
  return sealToken(
    keys,
    {
      investigationId,
      generatedBy: over.generatedBy ?? ME,
      policyVersion: over.policyVersion ?? 'none',
      modelRef: 'claude-sonnet-5-5',
      promptId: 'case-summary',
      promptVersion: '1',
      sentences: over.sentences ?? [{ text: 'Widget one is linked to widget two.', cites: ['n1', 'n2'] }, { text: 'Widget two is listed.', cites: ['n2'] }],
      inputRefs: [{ key: 'n1', kind: 'entity', ref: W1 }, { key: 'n2', kind: 'entity', ref: W2 }],
      propertyValuesSent: false,
      runId: RUN,
      mask: false,
      wordListVersion: 1,
      templates: [{ storable: false, reason: 'unlisted-word' }, { storable: false, reason: 'unlisted-word' }],
    },
    over.now ?? Date.now(),
  );
}

const two = { kind: 'view', format: 'json', entities: [W1, W2] };
const fileOf = async (rig: ExportRig, response: { json(): unknown }) => {
  const record = exportSchema.parse(response.json());
  const bytes = (await rig.download(record.id)).rawPayload;
  return JSON.parse(bytes.toString('utf8')) as unknown;
};

async function rigOf(options: { readonly previewOn?: boolean; readonly available?: boolean; readonly widgets?: string[]; readonly grantsVersion?: () => number; readonly refusesEvents?: boolean; readonly switchLook?: SwitchLook } = {}) {
  const rig = await startExportRig({ ...(options.refusesEvents === true ? { directAudit: true, failAudit: (action: string) => action === 'export.create' } : {}), extension: { name: 'summary', routeGroups: [] }, previewOn: options.previewOn ?? true, caseSummarizer: summarizer(options.available === undefined ? {} : { available: options.available }), widgets: options.widgets ?? ['W-1', 'W-2'], ...(options.switchLook === undefined ? {} : { switchLook: options.switchLook }), ...(options.grantsVersion === undefined ? {} : { grantsVersion: options.grantsVersion }) });
  const investigation = await rig.open();
  return { rig, id: investigation.id };
}

describe('an export that includes the AI case summary', () => {
  it('holds the labelled summary in a JSON file, with the model, the two-part coverage and cites that are the refs of elements of the same file', async () => {
    const { rig, id } = await rigOf();
    const response = await rig.create(id, { ...two, summaryToken: tokenOf(id) });
    expect(response.statusCode).toBe(201);
    const file = exportFileSchema.parse(await fileOf(rig, response));
    expect(file.summary).toMatchObject({ label: 'AI-drafted', model: 'claude-sonnet-5-5' });
    expect(file.summary?.sentences.map((sentence) => sentence.text)).toEqual(['Widget one is linked to widget two.', 'Widget two is listed.']);
    expect(file.summary?.coverage?.summary).toBe('The draft cites 2 of the 2 shown elements.');
    expect(file.summary?.coverage?.retrieval).toMatch(/^2 shown/u);
    const refs = new Set(file.entities.map((node) => JSON.stringify(node.ref)));
    for (const sentence of file.summary?.sentences ?? []) for (const cite of sentence.cites) expect(refs.has(JSON.stringify(cite.ref))).toBe(true);
    await rig.stop();
  });

  it('holds no summary key in a file made without a token', async () => {
    const { rig, id } = await rigOf();
    const response = await rig.create(id, two);
    expect(Object.keys((await fileOf(rig, response)) as object)).toEqual(['header', 'entities', 'relationships']);
    await rig.stop();
  });

  it('refuses every token that cannot be used as one answer, with no export row and no file', async () => {
    const cases: readonly [string, (id: string) => string, Parameters<typeof rigOf>[0]?][] = [
      ['an expired token', (id) => tokenOf(id, { now: Date.now() - 31 * 60_000 }), undefined],
      ['a token of another person', (id) => tokenOf(id, { generatedBy: 'someone-else' }), undefined],
      ['a token of another investigation', () => tokenOf('0192f000-0000-7000-8000-0000000000c9'), undefined],
      ['a token sealed under another policy version', (id) => tokenOf(id, { policyVersion: 'p0' }), undefined],
      ['an unreadable token', () => 'not-a-token', undefined],
      ['a token with summaries not available', (id) => tokenOf(id), { available: false }],
      ['a token with the AI preview off', (id) => tokenOf(id), { previewOn: false }],
    ];
    for (const [name, token, options] of cases) {
      const { rig, id } = await rigOf(options ?? {});
      const response = await rig.create(id, { ...two, summaryToken: token(id) });
      expect(response.statusCode, name).toBe(403);
      expect(response.json(), name).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'summary-refused' } } });
      expect(Object.keys((response.json() as { error: { details: object } }).error.details), name).toEqual(['reason']);
      expect(JSON.stringify(response.json()), name).not.toMatch(/token|expired|policy|preview|available|another/iu);
      expect(rig.store.exports.rows, name).toHaveLength(0);
      await rig.stop();
    }
  });

  it('refuses a token sent for a picture as INVALID_REQUEST', async () => {
    const { rig, id } = await rigOf();
    const response = await rig.create(id, { kind: 'view', format: 'png', entities: [W1], summaryToken: tokenOf(id) });
    expect(response.statusCode).toBe(400);
    await rig.stop();
  });

  it('drops a sentence that cites an element the export does not hold, without a message, and keeps the others', async () => {
    const { rig, id } = await rigOf({ widgets: ['W-1'] });
    const only = { kind: 'view', format: 'json', entities: [W1] };
    const kept = exportFileSchema.parse(await fileOf(rig, await rig.create(id, { ...only, summaryToken: tokenOf(id, { sentences: [{ text: 'Widget one is listed.', cites: ['n1'] }, { text: 'Widget two is listed.', cites: ['n2'] }] }) })));
    expect(kept.summary?.sentences.map((sentence) => sentence.text)).toEqual(['Widget one is listed.']);
    expect(kept.summary?.coverage?.summary).toBe('The draft cites 1 of the 1 shown elements.');
    const none = exportFileSchema.parse(await fileOf(rig, await rig.create(id, { ...only, summaryToken: tokenOf(id) })));
    expect(none.summary?.sentences).toEqual([]);
    expect(none.summary?.coverage?.summary).toBe('No sentence was kept.');
    await rig.stop();
  });
});

const unzipped = (bytes: Buffer): { readonly names: string[]; readonly read: (name: string) => string } => {
  const folder = mkdtempSync(join(tmpdir(), 'nbx-summary-zip-'));
  const path = join(folder, 'x.zip');
  writeFileSync(path, bytes);
  const names = execFileSync('unzip', ['-Z1', path], { encoding: 'utf8' }).trim().split('\n');
  return { names, read: (name) => execFileSync('unzip', ['-p', path, name], { encoding: 'utf8' }) };
};

describe('the summary in a CSV export, the absence everywhere else, the audit and the replay', () => {
  it('adds summary.csv to the zip with header lines, a guarded sentence cell and cites that name rows of the entities file', async () => {
    const { rig, id } = await rigOf();
    const token = tokenOf(id, { sentences: [{ text: '=Widget one is listed.', cites: ['n1'] }, { text: '@Widget two is listed.', cites: ['n2', 'n1'] }] });
    const response = await rig.create(id, { kind: 'view', format: 'csv', entities: [W1, W2], summaryToken: token });
    expect(response.statusCode).toBe(201);
    const zip = unzipped((await rig.download(exportSchema.parse(response.json()).id)).rawPayload);
    expect(zip.names).toEqual(['entities.csv', 'relationships.csv', 'summary.csv']);
    const summary = zip.read('summary.csv');
    expect(summary).toContain('# AI-drafted');
    expect(summary).toContain('# model: claude-sonnet-5-5');
    expect(summary).toMatch(/# coverage: The draft cites 2 of the 2 shown elements\./u);
    expect(summary).toContain('"\'=Widget one is listed."');
    expect(summary).toContain('"\'@Widget two is listed.","entity:widget:W-2;entity:widget:W-1"');
    const entities = zip.read('entities.csv');
    for (const cite of ['W-1', 'W-2']) expect(entities).toContain(`"widget","${cite}"`);
    await rig.stop();
  });

  it('writes an id that holds a colon or a semicolon percent-encoded, so a cite is never read as two', async () => {
    const odd = el('widget', 'W:1;x%');
    const { rig, id } = await rigOf({ widgets: ['W-1', 'W:1;x%'] });
    const token = sealToken(keys, { investigationId: id, generatedBy: ME, policyVersion: 'none', modelRef: 'm', promptId: 'case-summary', promptVersion: '1', sentences: [{ text: 'Widget one is listed.', cites: ['n1'] }], inputRefs: [{ key: 'n1', kind: 'entity', ref: odd }], propertyValuesSent: false, runId: RUN, mask: false, wordListVersion: 1, templates: [{ storable: false, reason: 'unlisted-word' }] }, Date.now());
    const response = await rig.create(id, { kind: 'view', format: 'csv', entities: [odd], summaryToken: token });
    expect(response.json()).toMatchObject({ status: 'ready' });
    const zip = unzipped((await rig.download(exportSchema.parse(response.json()).id)).rawPayload);
    expect(zip.read('summary.csv')).toContain('entity:widget:W%3A1%3Bx%25');
    expect(zip.read('entities.csv')).toContain('"W:1;x%"');
    await rig.stop();
  });

  it('carries no summary text, key or file name in any format when no token was sent, and a picture refuses one', async () => {
    const { rig, id } = await rigOf();
    const json = JSON.stringify(await fileOf(rig, await rig.create(id, two)));
    expect(json).not.toMatch(/summary|AI-drafted/u);
    const csv = await rig.create(id, { kind: 'view', format: 'csv', entities: [W1, W2] });
    const zip = unzipped((await rig.download(exportSchema.parse(csv.json()).id)).rawPayload);
    expect(zip.names).toEqual(['entities.csv', 'relationships.csv']);
    for (const name of zip.names) expect(zip.read(name)).not.toMatch(/AI-drafted|summary/u);
    const png = await rig.create(id, { kind: 'view', format: 'png', entities: [W1, W2] });
    expect(png.statusCode).toBe(201);
    expect(JSON.stringify(png.json())).not.toMatch(/summary|AI-drafted/u);
    await rig.stop();
  });

  it('audits an export with a summary with the run id and the counts, never a sentence, and a refused token as denied without it', async () => {
    const { rig, id } = await rigOf();
    const token = tokenOf(id);
    await rig.create(id, { ...two, summaryToken: token });
    await rig.create(id, { ...two, summaryToken: tokenOf(id, { generatedBy: 'someone-else' }) });
    const events = rig.events.filter((event) => event.action === 'export.create');
    expect(events).toEqual([
      expect.objectContaining({ result: 'success', detail: { export: { format: 'json', entities: 2, relationships: 0, maskedFields: 0, summary: { runId: RUN, kept: 2, dropped: 0 } } } }),
      expect.objectContaining({ result: 'denied', detail: { export: { format: 'json', refusal: 'summary-refused' } } }),
    ]);
    expect(JSON.stringify(rig.events)).not.toMatch(/Widget one|AI-drafted|summaryToken/u);
    await rig.stop();
  });

  it('refuses a token the same when the writer rejects the event of the refusal', async () => {
    const answers = [];
    for (const refusesEvents of [false, true]) {
      const { rig, id } = await rigOf({ refusesEvents });
      const refused = await rig.create(id, { ...two, summaryToken: tokenOf(id, { generatedBy: 'someone-else' }) });
      answers.push([refused.statusCode, refused.json().error.code]);
      await rig.stop();
    }
    expect(answers[1]).toEqual(answers[0]);
  });

  it('answers a repeat of the same key and body from the stored result, and refuses another token under the same key as a reuse of the key', async () => {
    const { rig, id } = await rigOf();
    const key = rig.newKey();
    const body = { ...two, summaryToken: tokenOf(id) };
    const first = await rig.create(id, body, key);
    const again = await rig.create(id, body, key);
    expect(again.statusCode).toBe(first.statusCode);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(rig.store.exports.rows).toHaveLength(1);
    const other = await rig.create(id, { ...two, summaryToken: tokenOf(id, { sentences: [{ text: 'Widget one is listed.', cites: ['n1'] }] }) }, key);
    expect(other.statusCode).toBe(409);
    await rig.stop();
  });

  it('refuses a token sealed before a rule hid a type', async () => {
    const rule = changingRule(exportMapping());
    const person = { role: 'investigator' as const, grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
    const rig = await startExportRig({ extension: { name: 'summary', routeGroups: [] }, previewOn: true, caseSummarizer: summarizer(), widgets: ['W-1', 'W-2'], policy: rule.policy, declaredTypesOf: rule.declaredTypesOf, principal: () => person });
    const { id } = await rig.open();
    const under = await sourceVersionOf(rule.policy, { principal: { ...LOCAL_IDENTITY.principal, ...person }, sourceId: 'demo' }, rule.declaredTypesOf);
    const token = tokenOf(id, { policyVersion: under });
    expect((await rig.create(id, { ...two, summaryToken: token })).statusCode).toBe(201);
    // the elements of the file are widgets, which stay visible: only the access the draft was made under has changed
    rule.change({ entityTypes: ['gadget'], relationshipTypes: [] });
    const refused = await rig.create(id, { ...two, summaryToken: token });
    expect(refused.statusCode, refused.body).toBe(403);
    await rig.stop();
  });

  it('refuses a token sealed under the policy version of before a change', async () => {
    let version = 1;
    const { rig, id } = await rigOf({ grantsVersion: () => version });
    const token = tokenOf(id, { policyVersion: 'investigator.g1.s0.m0' });
    expect((await rig.create(id, { ...two, summaryToken: token })).statusCode).toBe(201);
    version = 2;
    expect((await rig.create(id, { ...two, summaryToken: token })).statusCode).toBe(403);
    await rig.stop();
  });
});

describe('the summary of an export is never less masked than the file', () => {
  const reading = (value: string, masked: boolean): Awaited<ReturnType<ShownReader['read']>> => {
    const node: GraphNode = { ref: W1, display: { title: 'Ana Silva', type: 'widget' }, properties: [{ key: 'tier', value, dataClass: 'text', masked }], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } };
    return { nodes: [node], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: masked ? 1 : 0, uncounted: 0, notRetrieved: { value: 0, quality: 'exact', scope: 'not yet retrieved' } };
  };

  async function exportWith(format: 'json' | 'csv', served: Awaited<ReturnType<ShownReader['read']>>, mask?: boolean) {
    const asked: unknown[] = [];
    const rig = await startExportRig();
    const opened = await rig.open();
    const service = createExportService({
    retentionDays: () => Promise.resolve(7),
      store: rig.store,
      files: rig.files,
      references: { toStored: (_source, _type, id) => id, entityId: (_source, _type, id) => id, rawValue: () => undefined },
      readRefs: { read: () => Promise.reject(new Error('nothing is downloaded here')) },
      reader: { read: (call) => (asked.push(call), Promise.resolve(served)) },
      mapping: rig.mapping,
      access: { require: () => Promise.resolve('none'), requireView: (call) => wholeViewsOf(rig.mapping).requireView(call).then((held) => ({ ...held, masksValues: (values: boolean) => values || served.maskedFields > 0 })), refuseNotOwner: () => Promise.reject(new Error('nothing of another person is changed here')), refuseUnreadable: () => Promise.reject(new Error('every source is readable here')), refuseType: () => Promise.reject(new Error('every type is there here')), hides: () => false, noteHidden: () => undefined, requireGrant: () => Promise.reject(new Error('no saved work is asked for here')), refuseHidden: () => Promise.reject(new Error('nothing is hidden here')), admit: () => undefined, readable: () => Promise.resolve([]), list: () => Promise.resolve({ version: 'none', sourceIds: [], restrictedOn: () => false, restrictionOn: () => undefined, versionOf: () => 'none' }), sourceVersion: () => Promise.resolve('none') },
      policy: { authorizeSource: () => Promise.resolve({ allowed: true }) },
      audit: { record: () => Promise.resolve() },
      refusalAudit: { record: () => Promise.resolve() },
      logger: { warn: () => undefined },
      summarizer: () => summarizer(),
      previewOn: true,
    });
    const token = sealToken(keys, { investigationId: opened.id, generatedBy: principalFixture.id, policyVersion: 'none', modelRef: 'm', promptId: 'case-summary', promptVersion: '1', sentences: [{ text: 'Ana Silva has tier "gold".', cites: ['n1'] }, { text: 'Ana Silva is listed.', cites: ['n1'] }], inputRefs: [{ key: 'n1', kind: 'entity', ref: W1 }], propertyValuesSent: true, runId: RUN, mask: false, wordListVersion: 2, templates: [{ storable: false, reason: 'property-value' }, { storable: false, reason: 'unlisted-word' }] }, Date.now());
    const made = await service.create({ traceId: 't', principal: principalFixture, investigationId: opened.id, request: { kind: 'view', format, entities: [W1], edges: [], aggregates: [], derived: [], summaryToken: token, ...(mask === undefined ? {} : { mask }) } });
    const bytes = (await rig.download(('id' in made ? made.id : ''))).rawPayload;
    await rig.stop();
    return { asked, bytes };
  }

  it.each(['json', 'csv'] as const)('reads a %s export with no mask, and keeps no sentence of a draft written unmasked when the file masks a value, in the file and in its summary', async (format) => {
    const masked = await exportWith(format, reading('g•••', true));
    expect(masked.asked).toHaveLength(1);
    expect(masked.asked[0]).not.toHaveProperty('mask');
    const text = format === 'json' ? masked.bytes.toString('utf8') : unzipped(masked.bytes).read('summary.csv');
    expect(text).not.toContain('gold');
    expect(text).not.toContain('Ana Silva is listed.');
    expect(text).not.toContain('has tier');
    const shown = await exportWith(format, reading('gold', false));
    const shownText = format === 'json' ? shown.bytes.toString('utf8') : unzipped(shown.bytes).read('summary.csv');
    expect(shownText).toContain('has tier');
  });

  it.each(['json', 'csv'] as const)('forwards mask true for a %s export and keeps no sentence of a draft written unmasked, in the file and in its summary', async (format) => {
    const masked = await exportWith(format, reading('g•••', true), true);
    expect(masked.asked[0]).toMatchObject({ mask: true });
    const text = format === 'json' ? masked.bytes.toString('utf8') : unzipped(masked.bytes).read('summary.csv');
    expect(text).not.toContain('gold');
    expect(text).not.toContain('has tier');
  });
});

describe('the AI summary of a person since made a Viewer, who keeps their grant on the source', () => {
  it('is in no new export, by the token made before or a repeat of the same request, and in no file made before', async () => {
    const person: { role: 'investigator' | 'viewer' } = { role: 'investigator' };
    const principal = () => ({ id: ME, displayName: 'Synthetic Person', role: person.role, grants: [{ sourceId: 'demo', viewSensitive: false }], grantsVersion: 0 });
    const roles = createRolePolicy();
    const rendered: string[] = [];
    const counted: CaseSummarizer = { ...summarizer(), renderForExport: (input) => (rendered.push(input.actorId), renderForExport(keys, input, Date.now())) };
    const rig = await startExportRig({ extension: { name: 'summary', routeGroups: [] }, previewOn: true, caseSummarizer: counted, principals: { resolve: async () => principal() }, policy: roles });
    const { id } = await rig.open();
    const token = tokenOf(id, { policyVersion: await sourceVersionOf(roles, { principal: principal(), sourceId: 'demo' }, undefined) });
    const key = rig.newKey();
    const asked = { ...two, summaryToken: token };
    const made = [await rig.create(id, asked, key), await rig.create(id, { ...asked, format: 'csv' })];
    expect(made.map((response) => response.statusCode)).toEqual([201, 201]);
    const exports = made.map((response) => exportSchema.parse(response.json()).id);
    const files = () => readdirSync(rig.directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    expect(files()).toHaveLength(2);

    person.role = 'viewer';
    expect(await roles.authorizeSource({ principal: principal(), sourceId: 'demo' })).toEqual({ allowed: true });
    const before = { rendered: rendered.length, reads: rig.executor.calls.length, rows: rig.store.exports.rows.length, events: rig.events.length };

    for (const response of [await rig.create(id, asked), await rig.create(id, asked, key), ...(await Promise.all(exports.map((made) => rig.download(made))))]) {
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'export-not-allowed' } } });
      expect(response.body).not.toContain('Widget one');
    }

    expect({ rendered: rendered.length, reads: rig.executor.calls.length, rows: rig.store.exports.rows.length }).toEqual({ rendered: before.rendered, reads: before.reads, rows: before.rows });
    expect(files()).toEqual([]);
    const refused = rig.events.slice(before.events);
    expect(refused.map((event) => [event.action, event.result]).sort()).toEqual([['export.create', 'denied'], ['export.create', 'denied'], ['export.download', 'denied'], ['export.download', 'denied']]);
    await rig.stop();
  });
});

describe('an export that includes the summary, made by a person something is hidden from', () => {
  const UNDER = 'investigator.g1.s0.m0';
  const policy = {
    authorizeSource: () => Promise.resolve({ allowed: true as const }),
    decidePerson: () => Promise.resolve({ ...communityDecision(), sensitiveGrant: false, policyVersion: 'investigator.g1' }),
    decideSource: () => Promise.resolve({ ...communityDecision(), sensitiveGrant: false, restrictedEntityTypes: ['gadget'], policyVersion: UNDER }),
  };

  it.each(['json', 'csv'] as const)('holds only the cited sentences that state no number, and no coverage line, as %s', async (format) => {
    const rig = await startExportRig({ extension: { name: 'summary', routeGroups: [] }, previewOn: true, caseSummarizer: summarizer(), widgets: ['W-1', 'W-2'], policy, declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set<string>(), ruleDigestOf: () => '0123456789abcdef' }) });
    const { id } = await rig.open();
    const response = await rig.create(id, { kind: 'view', format, entities: [W1, W2], summaryToken: tokenOf(id, { policyVersion: `${UNDER}.r0123456789abcdef`, sentences: [{ text: 'The records are linked.', cites: ['n1', 'n2'] }, { text: 'The record is listed.', cites: ['n2'] }, { text: 'Two widgets are listed.', cites: ['n1', 'n2'] }, { text: 'No record is missing.', cites: [] }] }) });
    expect(response.statusCode).toBe(201);
    const bytes = (await rig.download(exportSchema.parse(response.json()).id)).rawPayload;
    if (format === 'json') {
      const file = exportFileSchema.parse(JSON.parse(bytes.toString('utf8')));
      expect(file.summary?.sentences).toHaveLength(2);
      expect(file.summary).not.toHaveProperty('coverage');
      expect(bytes.toString('utf8')).not.toMatch(/Two widgets|No record is missing/u);
    } else {
      const summary = unzipped(bytes).read('summary.csv');
      expect(summary).toContain('The record is listed.');
      // the file's own header keeps its line; the summary's two are left out
      expect(summary.match(/# coverage:/gu)).toHaveLength(1);
      expect(summary).not.toContain('The draft cites');
      expect(summary).not.toMatch(/Two widgets|No record is missing/u);
    }
    await rig.stop();
  });
});

describe('an export while the console has the AI case summary off', () => {
  /** The summary is on for the first `looks` looks at the switch and off from then on. */
  const offAfter = (looks: number): SwitchLook => {
    let seen = 0;
    return async () => (++seen > looks ? 'ai-off' : undefined);
  };
  const refusalsOf = (rig: ExportRig) => rig.events.filter((event) => event.action === 'export.create' && event.result === 'denied');

  it('leaves the summary to the deployment’s settings where nobody signs in, whatever is saved', async () => {
    const { rig, id } = await rigOf();
    rig.store.readSettings = async () => ({ 'features.summary': { version: 2, value: false } });
    expect((await rig.create(id, { ...two, summaryToken: tokenOf(id) })).statusCode).toBe(201);
    await rig.stop();
  });

  it('refuses one that asks for the summary, gives no stored answer again, and still makes one without it', async () => {
    let off = false;
    const { rig, id } = await rigOf({ switchLook: async () => (off ? 'ai-off' : undefined) });
    const body = { ...two, summaryToken: tokenOf(id) };
    const key = 'export-summary-key-0001';
    expect((await rig.create(id, body, key)).statusCode).toBe(201);
    off = true;
    for (const response of [await rig.create(id, body, key), await rig.create(id, body)]) expect([response.statusCode, response.json().error.details]).toEqual([403, { reason: 'summary-refused' }]);
    expect(refusalsOf(rig)).toHaveLength(2);
    expect((await rig.create(id, two)).statusCode).toBe(201);
    await rig.stop();
  });

  it.each([1, 2])('makes no file when the switch goes off after %i looks, and records the refusal', async (looks) => {
    const { rig, id } = await rigOf({ switchLook: offAfter(looks) });
    const response = await rig.create(id, { ...two, summaryToken: tokenOf(id) });
    expect([response.statusCode, response.json().error.details]).toEqual([403, { reason: 'summary-refused' }]);
    expect(refusalsOf(rig)).toHaveLength(1);
    expect(rig.events.filter((event) => event.action === 'export.create' && event.result !== 'denied')).toEqual([]);
    await rig.stop();
  });

  it.each([0, 1, 2])('keeps nothing under the key when one look after %i says off, so the same key makes the file once the summary is on', async (looks) => {
    let seen = 0;
    const { rig, id } = await rigOf({ switchLook: async () => (++seen === looks + 1 ? 'ai-off' : undefined) });
    const body = { ...two, summaryToken: tokenOf(id) };
    const key = 'export-summary-key-0002';
    const refused = await rig.create(id, body, key);
    expect([refused.statusCode, refused.json().error.details]).toEqual([403, { reason: 'summary-refused' }]);
    expect(rig.events.filter((event) => event.action === 'export.create' && event.result !== 'denied')).toEqual([]);
    const made = await rig.create(id, body, key);
    expect([made.statusCode, made.headers['idempotent-replay']]).toEqual([201, undefined]);
    await rig.stop();
  });
});
