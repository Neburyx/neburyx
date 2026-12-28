import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sealToken } from '@neburyx/ee-ask';
import { createCaptureRoute, createListRoutes, createPackDownloadRoute, createPackReadRoute, readPack } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testSigner } from '@neburyx/ee-evidence/testing';
import { z } from 'zod';
import { AI_NOTES_MAX_SENTENCES, copyToNotesResponseSchema, type AiNotesDescriptor, type ElementRef, type StoredEdgeRef, createExportResponseSchema, evidencePackCreatedSchema, lookupPrepareResponseSchema, openInvestigationResponseSchema, savedPatternSchema, type CaseSummarizer, type ExtensionRequest, type PolicyProvider } from '@neburyx/contracts';
import type { AppStore } from '../app-store.js';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import { createExportFileStore } from '../exports/store.js';
import { loadLookupConfig } from '../lookup/load.js';
import type { MappingModel, SourceModel } from '../mapping/model.js';
import type { Principal } from '../seams/seams.js';
import { memoryAppStore } from './app-store.js';
import { FUZZ_TOKEN_KEYS, startFuzzRig, type FuzzRig } from './fuzz-rig.js';
import { destinationOf, lookupFileText, makeLookupFile } from './lookup.js';
import { mappingGraph, type Link, type MappingGraph, type RecordRef } from './mapping-graph.js';
import { testSourceGate } from './source-gate.js';
import { serverExecutor } from './source-tester.js';
import { communitySeams } from '../seams/community-seams.js';
import { createSourceTester } from '../source-test/tester.js';

export interface Request {
  /** What kind of read this is. */
  readonly kind: string;
  readonly method: 'GET' | 'POST' | 'PUT';
  readonly url: string;
  readonly body?: Readonly<Record<string, unknown>>;
}

export interface Answer {
  readonly request: Request;
  readonly status: number;
  readonly body: string;
  /** Where an answer sends the browser. */
  readonly location?: string;
  /** Values that a record the answer may show holds as its own, though they are also another record's. */
  readonly copied?: readonly string[];
}

export interface Reader {
  readonly mapping: MappingModel;
  readonly declaredTypesOf: DeclaredTypesOf;
  /** The policy that hides from the person whatever `hidden` gives when it is asked. */
  readonly hiding: (hidden: () => readonly string[]) => PolicyProvider;
  /** The person as the role they are asked for, who reads every value. */
  readonly personOf: (role: Principal['role']) => Principal;
}

/** The text of a file of a ZIP archive or of any other file. */
function textOf(bytes: Buffer): string {
  if (bytes.subarray(0, 2).toString('latin1') !== 'PK') return bytes.toString('utf8');
  const folder = mkdtempSync(join(tmpdir(), 'nbx-packs-zip-'));
  try {
    writeFileSync(join(folder, 'file.zip'), bytes);
    return execFileSync('unzip', ['-p', join(folder, 'file.zip')], { encoding: 'utf8' });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Every record and relationship of the graph as a stored draft names them, so the draft holds something of every type. */
function draftOf(source: SourceModel, graph: MappingGraph, basis: string) {
  const at = ({ entityType, stableId }: RecordRef) => ({ t: entityType, id: stableId });
  const stored = graph.links.map((link) => ({ t: link.type, from: at(link.from), to: at(link.to), ...(link.stableId === undefined ? {} : { id: link.stableId }) }));
  const derived = source.derived.map((rule) => ({ t: rule.via[0], from: { t: rule.from, id: graph.idOf(rule.from) }, to: { t: rule.to, id: graph.idOf(rule.to, 2) }, ruleId: rule.id }));
  const edges = [...stored, ...derived];
  const nodes = graph.records.map(at);
  const types = source.entities.map((entity) => entity.type);
  const relationshipTypes = [...new Set(source.relationships.map((row) => row.type))];
  return {
    notes: null,
    basis,
    layout: {
      schemaVersion: 1,
      layout: 'force',
      nodes: nodes.map((node) => ({ ...node, pinned: false, hidden: false, groupId: `type:${node.t}` })),
      edges: edges.map((edge) => ({ ...edge, hidden: false })),
      groups: types.map((type) => ({ id: `type:${type}`, label: type, by: 'entityType', members: nodes.filter((node) => node.t === type) })),
    },
    queryContext: {
      schemaVersion: 1,
      loaded: { nodes, edges },
      expansions: nodes.map((from) => ({ from, relTypes: relationshipTypes, neighborTypes: types, window: null, sort: 'default', pages: 1 })),
      filters: {
        entityTypes: types,
        relTypes: relationshipTypes,
        time: { days: 30 },
        properties: source.entities.flatMap((entity) => entity.filterable.slice(0, 1).map((key) => ({ on: 'entity', type: entity.type, key, kind: 'text', op: 'in', values: ['a'] }))),
      },
    },
  };
}

/** The references of the records and relationships of the given types, as the export, capture and summary routes take them. */
function elementsOf(source: SourceModel, graph: MappingGraph, types: ReadonlySet<string>) {
  const sourceId = source.id;
  const at = (ref: RecordRef) => ({ sourceId, ...ref });
  const seen = (link: Link): boolean => types.has(link.from.entityType) && types.has(link.to.entityType);
  return {
    entities: graph.records.filter((record) => types.has(record.entityType)).map(at),
    edges: graph.links.filter(seen).flatMap((link) => (link.stableId === undefined ? [] : [{ sourceId, type: link.type, from: link.from.entityType, to: link.to.entityType, stableId: link.stableId }])),
    aggregates: graph.links.filter(seen).flatMap((link) => (link.stableId === undefined ? [{ sourceId, aggregate: { type: link.type, from: at(link.from), to: at(link.to) } }] : [])),
    derived: source.derived
      .filter((rule) => [rule.from, rule.to, ...rule.via.filter((_step, place) => place % 2 === 1)].every((type) => types.has(type)))
      .map((rule) => ({ sourceId, derived: { ruleId: rule.id, from: at({ entityType: rule.from, stableId: graph.idOf(rule.from) }), to: at({ entityType: rule.to, stableId: graph.idOf(rule.to, 2) }) } })),
  };
}

/** A record or a stored relationship as a sentence of a summary cites it. */
type CitedElement = { readonly kind: 'entity'; readonly ref: ElementRef } | { readonly kind: 'relationship'; readonly ref: StoredEdgeRef };

/** A draft of one sentence for each record and relationship type of the graph, sealed as the application seals a summary, so it can be copied to the notes of an investigation. */
function summaryOf(source: SourceModel, graph: MappingGraph, held: { readonly investigationId: string; readonly generatedBy: string; readonly policyVersion: string }): string {
  const sourceId = source.id;
  const entities: CitedElement[] = graph.records.map((record) => ({ kind: 'entity' as const, ref: { sourceId, ...record } }));
  const relationships: CitedElement[] = graph.links.flatMap((link) => (link.stableId === undefined ? [] : [{ kind: 'relationship' as const, ref: { sourceId, type: link.type, from: link.from.entityType, to: link.to.entityType, stableId: link.stableId } }]));
  const typed = (element: CitedElement): string => (element.kind === 'entity' ? element.ref.entityType : element.ref.type);
  const cited = [...new Map([...entities, ...relationships].map((element) => [typed(element), element])).values()].slice(0, AI_NOTES_MAX_SENTENCES);
  const templates = cited.map((element, at) => {
    const name = `‹entity#${at + 1}›`;
    const descriptor: AiNotesDescriptor = element.kind === 'entity' ? element : { kind: 'type', of: element };
    return { storable: true as const, text: `${name} is linked.`, placeholders: [{ name, descriptor }] };
  });
  return sealToken(
    FUZZ_TOKEN_KEYS,
    {
      ...held,
      modelRef: 'stand-in',
      promptId: 'case-summary',
      promptVersion: '1',
      sentences: templates.map((template, at) => ({ text: template.text, cites: [`n${at + 1}`] })),
      inputRefs: cited.map((element, at) => ({ key: `n${at + 1}`, ...element })),
      propertyValuesSent: false,
      runId: '0192f000-0000-7000-8000-0000000000aa',
      // a person the policy masks may copy only a summary made masked
      mask: true,
      wordListVersion: 2,
      templates,
    },
    Date.now(),
  );
}

/** The version of the person's decision on the source, which a summary is sealed under. */
const versionRoute = (sourceId: string) => ({
  method: 'GET' as const,
  url: '/v1/decision-version',
  permission: 'principal' as const,
  responseSchema: z.unknown(),
  handler: async (request: ExtensionRequest) => ({ version: await request.policyVersion?.(sourceId) }),
});

/** What a route of an extension is handed about the source, written out as the answer of a route of its own. */
const catalogRoute = (sourceId: string) => ({
  method: 'GET' as const,
  url: '/v1/catalogs',
  permission: 'principal' as const,
  responseSchema: z.unknown(),
  handler: async (request: ExtensionRequest) => [
    await request.askPatterns?.(sourceId),
    request.typeDescriptions?.(sourceId),
    request.relationshipEnds?.(sourceId),
    request.analysisRoles?.(sourceId),
    request.packPatterns?.(sourceId),
    [...(request.screeningRoles?.(sourceId) ?? [])],
  ],
});

/** A destination of an outside lookup for every entity type, which sends the type's stable ID. */
const lookupOf = (mapping: MappingModel, source: SourceModel) =>
  loadLookupConfig(makeLookupFile(lookupFileText(...source.entities.map((entity, at) => destinationOf({ id: `outside-${at}`, fields: [{ entityType: entity.type, property: entity.stableId, parameter: `subject_${at}` }] })))), mapping);

/** A source tester whose gate decides with the application's own policy, over a source whose schema fits its mapping. */
function testerOf(reader: Reader, hidden: () => readonly string[], store: AppStore) {
  const { coordinator, audit, readAudit } = communitySeams();
  const { gate } = testSourceGate(reader.mapping, { executor: serverExecutor(), declaredTypesOf: reader.declaredTypesOf, seams: { policy: reader.hiding(hidden), coordinator, audit, readAudit } });
  return createSourceTester({ gate, mapping: reader.mapping, store });
}

/**
 * What the reads of work saved while nothing was hidden answer once it is: the investigations, their views, the files made from them, what a summarizer is given to write from, and what is told of the source to an extension
 * and to an outside lookup. The person saves everything of the source, with one
 * investigation that starts at the type and one that starts at another, and then reads as `role` with `hidden` hidden.
 */
export async function savedWorkReads(reader: Reader, type: string, role: Principal['role'], hidden: readonly string[]): Promise<readonly Answer[]> {
  const [source] = reader.mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const graph = mappingGraph(source);
  const sourceId = source.id;
  const other = source.entities.find((entity) => entity.type !== type)?.type ?? type;
  const state: { hidden: readonly string[]; person: Principal } = { hidden: [], person: reader.personOf('investigator') };
  const directory = join(mkdtempSync(join(tmpdir(), 'nbx-packs-')), 'exports');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const packs = createStubEvidencePackStore();
  const answers: Answer[] = [];
  const handed: Request = { kind: 'summarizer input', method: 'POST', url: '/v1/summary' };
  const summarizer: CaseSummarizer = {
    maxElements: 300,
    availability: () => ({ available: true }),
    summarize: (input) => {
      // what a prompt is built from: the record of the read, the names to hold back and the catalog are never sent to a model
      const { readUnder: _readUnder, ...reading } = input.reading;
      answers.push({ request: handed, status: 200, body: JSON.stringify(reading) });
      return Promise.resolve({ status: 'ok', sentences: [], citations: [], coverage: { retrieval: '0 shown', summary: 'No sentence was kept.' }, removedCount: 0, sent: 'sent', model: 'stand-in', calls: 1, summaryToken: 'v1.stand-in' });
    },
  };
  const audit = { record: () => Promise.resolve() };
  const sent: Request = { kind: 'lookup sent', method: 'POST', url: '/v1/lookup/send' };
  const lookupTransport = {
    send: (call: { readonly parameters: unknown }) => {
      answers.push({ request: sent, status: 200, body: JSON.stringify(call.parameters) });
      return Promise.resolve({ status: 'unavailable' as const, code: 'connect-failed' as const });
    },
  };
  const ready = { ready: true as const, store: packs, signer: testSigner };
  const store = memoryAppStore();
  await store.syncSources(reader.mapping.sources);
  const rig: FuzzRig = await startFuzzRig({
    mapping: reader.mapping,
    declaredTypesOf: reader.declaredTypesOf,
    seams: { policy: reader.hiding(() => state.hidden), principals: { resolve: () => Promise.resolve(state.person) } },
    respond: graph.respond,
    store,
    exportFiles: createExportFileStore(directory),
    routeGroups: [
      {
        routes: [
          createCaptureRoute({ current: () => ready, audit: () => audit }),
          createPackReadRoute({ current: () => ready, durable: () => audit, logger: () => undefined }),
          createPackDownloadRoute({ current: () => ready, durable: () => audit, logger: () => undefined }),
          ...createListRoutes({ current: () => ready, retentionDays: () => 30 }),
          catalogRoute(sourceId),
          versionRoute(sourceId),
        ],
      },
    ],
    summarizer,
    lookup: lookupOf(reader.mapping, source),
    lookupTransport,
    sourceTester: testerOf(reader, () => state.hidden, store),
  });

  let keys = 0;
  const send = async (request: Request, headers: Readonly<Record<string, string>> = {}) => {
    const response =
      request.method === 'GET'
        ? await rig.app.inject({ method: 'GET', url: request.url })
        : await rig.app.inject({ method: request.method, url: request.url, ...(request.body === undefined ? { headers } : { payload: JSON.stringify(request.body), headers: { 'content-type': 'application/json', 'idempotency-key': `packs-saved-key-${(keys += 1)}`, ...headers } }) });
    return response;
  };
  const read = async (request: Request, headers: Readonly<Record<string, string>> = {}) => {
    const response = await send(request, headers);
    answers.push({ request, status: response.statusCode, body: response.body });
    return response;
  };

  const saved: { readonly id: string; readonly viewId: string; version: number }[] = [];
  for (const start of [type, other]) {
    const opened = await send({ kind: 'open', method: 'POST', url: '/v1/investigations', body: { sourceId, entity: { sourceId, entityType: start, stableId: graph.idOf(start) } } });
    const { investigation, basis } = openInvestigationResponseSchema.parse(opened.json());
    const path = `/v1/investigations/${investigation.id}`;
    const draft = await send({ kind: 'draft', method: 'PUT', url: `${path}/draft`, body: draftOf(source, graph, basis ?? '') }, { 'if-match': '"1"' });
    if (draft.statusCode !== 200) throw new Error(`the draft was not stored: ${draft.body}`);
    const view = await send({ kind: 'view', method: 'POST', url: `${path}/views`, body: { name: 'Whole', notes: null } }, { 'if-match': '"2"' });
    const { view: named, draft: stored } = view.json<{ view: { id: string }; draft: { version: number } }>();
    saved.push({ id: investigation.id, viewId: named.id, version: stored.version });
  }

  const walks = source.relationships.map((row) => ({ kind: 'definition', definition: { anchorType: row.from, steps: [{ relationshipTypes: [row.type], direction: 'out', arrivesAt: row.to }] }, anchor: { entityType: row.from, stableId: graph.idOf(row.from) } }));
  const presets = source.presets.map((preset) => ({ kind: 'preset-run', presetId: preset.id, params: {} }));
  const patterns: string[] = [];
  for (const [at, pattern] of [...walks, ...presets].entries()) {
    const kept = await send({ kind: 'pattern', method: 'POST', url: '/v1/patterns', body: { sourceId, name: `Kept ${at}`, ...pattern } });
    if (kept.statusCode !== 201) throw new Error(`the pattern was not saved: ${kept.body}`);
    patterns.push(savedPatternSchema.parse(kept.json()).id);
  }

  const everything = new Set(source.entities.map((entity) => entity.type));
  const visible = new Set([...everything].filter((each) => !hidden.includes(each)));
  const last = saved[1];
  if (last === undefined) throw new Error('the investigations were not saved');
  const id = last.id;
  const path = `/v1/investigations/${id}`;

  // what is made while nothing is hidden and used once something is: an export, a pack, two summaries to paste and approved lookups; made in the role that uses it, and by an investigator for a viewer, who can make none
  state.person = reader.personOf(role === 'viewer' ? 'investigator' : role);
  const all = elementsOf(source, graph, everything);
  const whole = { kind: 'view', format: 'json', ...all };
  const earlierExport = createExportResponseSchema.parse((await send({ kind: 'export', method: 'POST', url: `${path}/exports`, body: whole })).json());
  if (!('id' in earlierExport)) throw new Error('the export was not made');
  const earlierPack = evidencePackCreatedSchema.parse((await send({ kind: 'capture', method: 'POST', url: `${path}/evidence-packs`, body: { entities: all.entities, edges: all.edges, aggregates: all.aggregates, derived: all.derived } })).json()).packId;
  const { version } = z.object({ version: z.string() }).parse((await send({ kind: 'version', method: 'GET', url: '/v1/decision-version' })).json());
  const summary = () => summaryOf(source, graph, { investigationId: id, generatedBy: state.person.id, policyVersion: version });
  const [copied, pasted] = [summary(), summary()];
  const paste = async (kind: string, summaryToken: string) => {
    const response = await read({ kind, method: 'POST', url: `${path}/draft/ai-notes`, body: { summaryToken, version: last.version } });
    if (response.statusCode === 200) last.version = copyToNotesResponseSchema.parse(response.json()).version;
  };
  await paste('earlier summary copied', copied);
  const approvals: string[] = [];
  // one for the type that will be hidden and one for a type that stays: a person holds only a few approvals at a time
  for (const approved of [type, other]) {
    const destinationId = `outside-${source.entities.findIndex((entity) => entity.type === approved)}`;
    const prepared = await send({ kind: 'approval', method: 'POST', url: '/v1/lookup/prepare', body: { investigationId: id, destinationId, ref: { entityType: approved, stableId: graph.idOf(approved) }, mask: true } });
    approvals.push(lookupPrepareResponseSchema.parse(prepared.json()).approvalToken);
  }

  state.hidden = hidden;
  // a provider that restricts a type changes the version of its decision, which what was made before is checked against
  const later = () => (hidden.length === 0 ? reader.personOf(role) : { ...reader.personOf(role), grantsVersion: 2 });
  state.person = later();

  const download = async (kind: string, url: string) => {
    const response = await send({ kind, method: 'GET', url });
    answers.push({ request: { kind, method: 'GET', url }, status: response.statusCode, body: textOf(response.rawPayload) });
  };
  await download('earlier export file', `/v1/exports/${earlierExport.id}/download`);
  await read({ kind: 'earlier pack', method: 'GET', url: `/v1/evidence-packs/${earlierPack}` });
  await download('earlier pack file', `/v1/evidence-packs/${earlierPack}/download`);
  await read({ kind: 'pack list', method: 'GET', url: '/v1/evidence-packs' });
  await read({ kind: 'investigation pack list', method: 'GET', url: `${path}/evidence-packs` });
  await paste('earlier summary pasted', pasted);
  await read({ kind: 'ai notes', method: 'GET', url: `${path}/draft/ai-notes` });
  for (const approvalToken of approvals) await read({ kind: 'approved lookup', method: 'POST', url: '/v1/lookup/send', body: { approvalToken, mask: true } });

  await read({ kind: 'investigation list', method: 'GET', url: '/v1/investigations' });
  await read({ kind: 'view list', method: 'GET', url: '/v1/views' });
  for (const { id, viewId, version } of saved) {
    const path = `/v1/investigations/${id}`;
    await read({ kind: 'saved investigation', method: 'GET', url: path });
    await read({ kind: 'investigation views', method: 'GET', url: `${path}/views` });
    await read({ kind: 'restored view', method: 'POST', url: `${path}/views/${viewId}/restore` }, { 'if-match': `"${version}"` });
  }
  await read({ kind: 'saved pattern list', method: 'GET', url: `/v1/patterns?sourceId=${sourceId}&limit=100` });
  for (const [at, patternId] of patterns.entries()) {
    const anchor = walks[at]?.anchor ?? { entityType: source.presets[at - walks.length]?.bind['anchor'] ?? type, stableId: graph.idOf(source.presets[at - walks.length]?.bind['anchor'] ?? type) };
    await read({ kind: 'saved pattern run', method: 'POST', url: `/v1/patterns/${patternId}/run`, body: { anchor } });
  }
  // another administrator, who is shown the work of others
  state.person = { ...reader.personOf('administrator'), id: '00000000-0000-4000-8000-0000000000aa' };
  await read({ kind: 'oversight list', method: 'GET', url: '/v1/investigations?oversight=true' });
  for (const each of saved) await read({ kind: 'oversight', method: 'GET', url: `/v1/investigations/${each.id}/oversight` });
  state.person = later();
  await read({ kind: 'me', method: 'GET', url: '/v1/me' });
  await read({ kind: 'catalogs', method: 'GET', url: '/v1/catalogs' });
  // only an administrator tests a source
  state.person = reader.personOf('administrator');
  await read({ kind: 'source test', method: 'POST', url: `/v1/sources/${sourceId}/test` });
  state.person = later();
  await read({ kind: 'lookup destinations', method: 'GET', url: `/v1/lookup/destinations?sourceId=${sourceId}` });
  for (const [at, entity] of source.entities.entries()) {
    await read({ kind: 'lookup preview', method: 'POST', url: '/v1/lookup/prepare', body: { investigationId: id, destinationId: `outside-${at}`, ref: { entityType: entity.type, stableId: graph.idOf(entity.type) } } });
  }

  // what the person can still name, which makes the files; and everything saved, which a person who may not see a type cannot name
  for (const types of [visible, everything]) {
    const which = types === visible ? 'visible' : 'saved';
    const elements = elementsOf(source, graph, types);
    const views = (['json', 'csv'] as const).map((format) => ({ kind: 'view', format, ...elements }));
    const tables = [
      { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', 'lastObserved'], rows: elements.entities, supporting: { edges: elements.edges, aggregates: elements.aggregates, loaded: [] } },
      { kind: 'table-csv', format: 'csv', tab: 'relationships', columns: ['relationship', 'from', 'to'], rows: elements.edges, ends: elements.entities.filter((end) => elements.edges.some((edge) => (edge.from === end.entityType && graph.links.some((link) => link.stableId === edge.stableId && link.from.stableId === end.stableId)) || (edge.to === end.entityType && graph.links.some((link) => link.stableId === edge.stableId && link.to.stableId === end.stableId)))) },
    ];
    for (const body of [...views, ...tables]) {
      const created = await read({ kind: `${which} export`, method: 'POST', url: `${path}/exports`, body });
      const file = created.statusCode === 201 ? createExportResponseSchema.parse(created.json()) : undefined;
      if (file === undefined || !('id' in file)) continue;
      const downloaded = await send({ kind: 'download', method: 'GET', url: `/v1/exports/${file.id}/download` });
      answers.push({ request: { kind: 'export file', method: 'GET', url: `/v1/exports/${file.id}/download` }, status: downloaded.statusCode, body: textOf(downloaded.rawPayload) });
    }
    const captured = await read({ kind: `${which} capture`, method: 'POST', url: `${path}/evidence-packs`, body: { entities: elements.entities, edges: elements.edges, aggregates: elements.aggregates, derived: elements.derived } });
    if (captured.statusCode === 201) {
      const pack = await packs.read(evidencePackCreatedSchema.parse(captured.json()).packId);
      for (const file of readPack(pack?.bytes ?? new Uint8Array()).files) {
        if (file.name !== 'SHA256SUMS.sig') answers.push({ request: { kind: 'pack file', method: 'GET', url: file.name }, status: 200, body: Buffer.from(file.bytes).toString('utf8') });
      }
    }
    await read({ kind: `${which} summary`, method: 'POST', url: '/v1/summary', body: { investigationId: id, sourceId, ...elements } });
  }

  await rig.app.close();
  rmSync(join(directory, '..'), { recursive: true, force: true });
  return answers;
}
