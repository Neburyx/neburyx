import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { edgeRefSegmentOf, sourceLinkSegmentOf, type PolicyProvider } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import { parseMapping } from '../mapping/load.js';
import type { MappingModel, SourceModel } from '../mapping/model.js';
import type { Principal } from '../seams/seams.js';
import { agentReads } from '../testing/agent-reads.js';
import { assistantReads } from '../testing/assistant-reads.js';
import { askFolderOf, askReads, intentsOf, type AskIntents } from '../testing/ask-reads.js';
import { removeAskFolders } from '../testing/ask-folder.js';
import { removeDemoFolders } from '../testing/demo-packs.js';
import { startFuzzRig, type FuzzRig } from '../testing/fuzz-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { removeLookupFolders } from '../testing/lookup.js';
import { mappingGraph, type MappingGraph, unanswered, valueLinksOf } from '../testing/mapping-graph.js';
import { pagedReads, pagedTypes, relatedReads } from '../testing/paged-reads.js';
import { SECOND_MAPPING } from '../testing/second-mapping.js';
import { savedWorkReads, type Answer, type Reader, type Request } from '../testing/saved-work-reads.js';

const at = (type: string, parameter: string) => ({ entityType: type, stableId: `$${parameter}` });

/** The mappings the product ships, found by listing their folder, so a new one joins the sweep by itself. Every name the sweep looks for is read from the mapping. */
const PACKS_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'domain-packs');
const packsIn = (root: string): readonly string[] => readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
const packMapping = (root: string, pack: string): MappingModel => parseMapping(readFileSync(join(root, pack, 'neburyx.yaml'), 'utf8'), 'neburyx.yaml');

const SYNTHETIC_INTENTS: AskIntents = {
  intents: {
    'show-one': { parameters: ['one'], template: 'entity', settings: { ref: at('sprocket', 'one') } },
    // one question that is not about the type every other is about
    'show-a-fitting': { parameters: ['one'], template: 'entity', settings: { ref: at('flange', 'one') } },
    'around-one': { parameters: ['one'], template: 'degree-preview', settings: { ref: at('sprocket', 'one') } },
    'seats-of-one': { parameters: ['one'], template: 'expand', settings: { ref: at('sprocket', 'one'), relTypes: ['SEATED_ON'], neighborTypes: ['flange'], direction: 'out', limit: 25 } },
    'find-one': { parameters: ['text'], template: 'search', settings: { entityTypes: ['sprocket'], text: '$text' } },
    'same-fitting': { parameters: ['one'], template: 'shared-attribute', settings: { ref: at('sprocket', 'one'), attributeType: 'flange', via: 'SEATED_ON' } },
    'meshed-with': { parameters: ['one'], template: 'linked-entities', settings: { ref: at('sprocket', 'one'), targetType: 'sprocket', via: ['MESHES_WITH'], direction: 'out' } },
    'rims-of': { parameters: ['one'], template: 'derived-rule-run', settings: { ref: at('sprocket', 'one'), ruleId: 'shared-rim' } },
    'why-linked': { parameters: ['first', 'second'], template: 'derived-edge-support', settings: { ruleId: 'shared-rim', ends: [at('sprocket', 'first'), at('sprocket', 'second')] } },
    // a query of the operator's own, over a property that is not masked
    'of-a-grade': { parameters: ['grade'], query: 'MATCH (c:Cog) WHERE c.grade = $grade RETURN c ORDER BY c.cogCode' },
    'path-between': { parameters: ['first', 'second'], template: 'shortest-paths', settings: { ends: [at('sprocket', 'first'), at('sprocket', 'second')], relTypes: ['MESHES_WITH'], maxHops: 3, limit: 5 } },
  },
};

interface Mapped {
  readonly name: string;
  readonly mapping: MappingModel;
  /** The intents of Ask over the mapping; a pack that ships none has none to ask. */
  readonly ask: AskIntents | undefined;
}

const packsUnder = (root: string): readonly Mapped[] => packsIn(root).map((pack) => ({ name: `the ${pack} pack`, mapping: packMapping(root, pack), ask: askFolderOf(join(root, pack)) }));

const MAPPINGS: readonly Mapped[] = [...packsUnder(PACKS_ROOT), { name: 'a mapping of no pack', mapping: SECOND_MAPPING, ask: SYNTHETIC_INTENTS }];

const firstSourceOf = (mapping: MappingModel): SourceModel => {
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  return source;
};

/** Every read of the source that a mapping gives the application, aimed at every type and relationship it declares. What is hidden changes none of them. */
/** A link to a record system for every entity type, and for the evidence of every relationship that declares one, with the types whose records it opens and whether the mapping gives it an address. */
function linksOf(source: SourceModel, graph: MappingGraph): readonly { readonly types: readonly string[]; readonly url: string; readonly opens: boolean }[] {
  const sourceId = source.id;
  return [
    ...source.entities.map((entity) => ({ types: [entity.type], url: `/v1/source-links/${sourceLinkSegmentOf({ form: 'entity', ref: { sourceId, entityType: entity.type, stableId: graph.idOf(entity.type) } })}`, opens: entity.link !== undefined })),
    ...source.relationships.flatMap((row, at) => {
      const [property] = row.evidence;
      if (row.evidenceLink === undefined || row.stableId === undefined || property === undefined) return [];
      const stableId = graph.relationshipIdOf(at);
      const record = `${stableId.slice(0, -1)}-1-${property}`;
      return [{ types: [row.from, row.to], url: `/v1/source-links/${sourceLinkSegmentOf({ form: 'stored', ref: { sourceId, type: row.type, from: row.from, to: row.to, stableId } })}?record=${record}`, opens: true }];
    }),
  ];
}

function requestsOf(source: SourceModel, graph: MappingGraph, templates: readonly string[]): readonly Request[] {
  const sourceId = source.id;
  const get = (kind: string, url: string): Request => ({ kind, method: 'GET', url });
  const post = (kind: string, url: string, body: Readonly<Record<string, unknown>>): Request => ({ kind, method: 'POST', url, body: { sourceId, ...body } });
  const refOf = (entityType: string) => ({ entityType, stableId: graph.idOf(entityType) });
  const fullRefOf = (entityType: string) => ({ sourceId, ...refOf(entityType) });
  // where both ends are of one type, the far end is the second record of it
  const farRefOf = (from: string, to: string) => ({ entityType: to, stableId: graph.idOf(to, from === to ? 2 : 1) });
  const perType = source.entities.flatMap((entity) => {
    const ref = refOf(entity.type);
    const neighbors = [...new Set(source.relationships.flatMap((row) => (row.from === entity.type ? [row.to] : row.to === entity.type ? [row.from] : [])))];
    return [
      get('entity', `/v1/entities/${sourceId}/${entity.type}/${ref.stableId}`),
      post('lookup', '/v1/entities/lookup', { ref }),
      post('read-refs', '/v1/graph/read-refs', { entities: [fullRefOf(entity.type)], edges: [] }),
      post('search', '/v1/search/entities', { text: ref.stableId }),
      post('degree preview', '/v1/graph/preview-expansion', { ref }),
      post('coverage', '/v1/graph/coverage', { entities: [{ ref: fullRefOf(entity.type), loadedRelationships: 0, loadedQuality: 'exact' }] }),
      ...neighbors.map((neighbor) => post('expand', '/v1/graph/expand', { ref, neighborTypes: [neighbor] })),
      post('derived neighbors', '/v1/graph/derived-neighbors', { ref }),
      post('open', '/v1/investigations', { entity: fullRefOf(entity.type) }),
      ...templates.map((id) => post('template run', `/v1/templates/${id}/run`, { params: { ref } })),
    ];
  });
  const perRelationship = source.relationships.flatMap((row, at) => {
    const definition = { anchorType: row.from, steps: [{ relationshipTypes: [row.type], direction: 'out', arrivesAt: row.to }] };
    const edge = row.stableId === undefined ? { sourceId, aggregate: { type: row.type, from: fullRefOf(row.from), to: { sourceId, ...farRefOf(row.from, row.to) } } } : { sourceId, type: row.type, from: row.from, to: row.to, stableId: graph.relationshipIdOf(at) };
    return [
      get('edge', `/v1/edges/${edgeRefSegmentOf(edge)}`),
      post('paths', '/v1/graph/paths', { from: refOf(row.from), to: farRefOf(row.from, row.to), relTypes: [row.type], maxHops: 2, limit: 25 }),
      post('pattern validation', '/v1/patterns/validate', { definition }),
      post('pattern preview', '/v1/patterns/preview', { definition }),
      post('pattern run', '/v1/patterns/run', { definition, anchor: refOf(row.from) }),
    ];
  });
  // the patterns a mapping ships, run as a person who opens one runs it
  const perPattern = (source.builtInDefinitions ?? []).map(({ id, definition }) => post(`shipped pattern ${id}`, '/v1/patterns/run', { definition, anchor: refOf(definition.anchorType) }));
  const perRule = source.derived.map((rule) => get('derived edge', `/v1/edges/${edgeRefSegmentOf({ sourceId, derived: { ruleId: rule.id, from: fullRefOf(rule.from), to: { sourceId, ...farRefOf(rule.from, rule.to) } } })}`));
  return [
    get('sources', '/v1/sources'),
    get('profile', `/v1/sources/${sourceId}/profile`),
    get('templates', `/v1/templates?sourceId=${sourceId}`),
    get('saved patterns', `/v1/patterns?sourceId=${sourceId}`),
    // every stable ID the source holds starts alike
    post('type-ahead search', '/v1/search/entities', { text: 'Qv', typeahead: true }),
    ...perType,
    ...perRelationship,
    ...perRule,
    ...perPattern,
    ...linksOf(source, graph).map(({ url }) => get('source link', url)),
  ];
}

const declaredBy =
  (mapping: MappingModel): DeclaredTypesOf =>
  (sourceId) => {
    const source = mapping.sources.find((candidate) => candidate.id === sourceId);
    return { entityTypes: new Set(source?.entities.map((entity) => entity.type)), relationshipTypes: new Set(source?.relationships.map((relationship) => relationship.type)) };
  };

/** The policy of the roles, with the entity types that `hidden` gives when it is asked hidden from the person. */
function hiding(hidden: () => readonly string[]): PolicyProvider {
  const roles = createRolePolicy();
  return {
    ...roles,
    decideSource: async (request) => {
      const decision = await roles.decideSource?.(request);
      if (decision === undefined) throw new Error('the role policy decides sources');
      return decision.allowed ? { ...decision, restrictedEntityTypes: [...hidden()] } : decision;
    },
  };
}

type Role = Principal['role'];
const ROLES: readonly Role[] = ['administrator', 'investigator', 'viewer'];

const personOf = (source: SourceModel, role: Principal['role']): Principal => ({ ...LOCAL_PRINCIPAL, role, grantsVersion: 1, grants: [{ sourceId: source.id, viewSensitive: true }] });

const readerOf = (mapping: MappingModel): Reader => ({ mapping, declaredTypesOf: declaredBy(mapping), hiding, personOf: (role) => personOf(firstSourceOf(mapping), role) });

const templateIdsOf = (source: SourceModel): readonly string[] => source.presets.map((preset) => preset.id);

async function send(rig: FuzzRig, request: Request, at: number): Promise<Answer> {
  const response =
    request.method === 'GET'
      ? await rig.app.inject({ method: 'GET', url: request.url })
      : await rig.app.inject({ method: 'POST', url: request.url, payload: JSON.stringify(request.body), headers: { 'content-type': 'application/json', 'idempotency-key': `packs-sweep-key-${at}` } });
  const location = response.headers.location;
  return { request, status: response.statusCode, body: response.body, ...(typeof location === 'string' ? { location } : {}) };
}

async function sweep(mapping: MappingModel, role: Role, hidden: readonly string[]): Promise<readonly Answer[]> {
  const source = firstSourceOf(mapping);
  const graph = mappingGraph(source);
  const person = personOf(source, role);
  const rig = await startFuzzRig({ mapping, declaredTypesOf: declaredBy(mapping), seams: { policy: hiding(() => hidden), principals: { resolve: () => Promise.resolve(person) } }, respond: graph.respond });
  const answers: Answer[] = [];
  for (const [at, request] of requestsOf(source, graph, templateIdsOf(source)).entries()) answers.push(await send(rig, request, at));
  return answers;
}

afterAll(() => {
  removeLookupFolders();
  removeAskFolders();
  removeDemoFolders();
});

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A name as a word of its own: a type named `case` is not found in `caseRef`. */
const wordOf = (name: string): RegExp => new RegExp(`(?<![A-Za-z])${escaped(name)}(?![A-Za-z])`);

/** The relationship mapping rows that end at a type, and whether something of the mapping names the type or one of them. */
const rowsOf = (source: SourceModel, type: string) => source.relationships.filter((row) => row.from === type || row.to === type);

/**
 * The prose the person who wrote the mapping gave what stays visible. It may use the hidden type's name as an ordinary word, as the description of one type may name another, so it is left out of the search for names; no
 * value is left out, and no prose of anything that names the hidden type.
 */
function proseOf(source: SourceModel, type: string): readonly string[] {
  const gone = new Set([type, ...rowsOf(source, type).map((row) => row.type)]);
  const stays = (names: readonly string[]): boolean => !names.some((name) => gone.has(name));
  return [
    ...source.entities.filter((entity) => entity.type !== type).map((entity) => entity.description),
    ...source.relationships.filter((row) => stays([row.from, row.to])).map((row) => row.description),
    ...source.presets.filter((preset) => stays(Object.values(preset.bind))).flatMap((preset) => [preset.name, ...Object.values(preset.labels)]),
    ...source.styleRules.filter((rule) => rule.appliesTo !== type).map((rule) => rule.label),
    // what the organization calls the reference of a case, which is no type of the source
    source.vocabulary.caseRef,
  ].filter((text) => text !== undefined);
}

/** A text of an answer or a request, under the key that holds it. */
interface Reading {
  readonly at: string;
  readonly text: string;
}

const textsOf = (value: unknown, at = ''): Reading[] => {
  if (typeof value === 'string') return [{ at, text: value }];
  if (typeof value !== 'object' || value === null) return [];
  if (Array.isArray(value)) return value.flatMap((each) => textsOf(each, at));
  return Object.entries(value).flatMap(([key, each]) => [{ at, text: key }, ...textsOf(each, key)]);
};

/** The texts of an answer, with what the base64 runs of a text decode to, which is how a cursor or a token holds what it holds. */
function readingsOf(body: string): readonly Reading[] {
  let texts: Reading[];
  try {
    texts = textsOf(JSON.parse(body));
  } catch {
    // a file of a table: each cell on its own
    texts = body.split(/[\n,]/).map((text) => ({ at: '', text }));
  }
  return texts.flatMap(({ at, text }) => [{ at, text }, ...(text.match(/[A-Za-z0-9_-]{16,}/g) ?? []).map((run) => ({ at, text: Buffer.from(run, 'base64url').toString('utf8') }))]);
}

/** The same words whatever trace ID or time they carry. */
const wordedAs = ({ at, text }: Reading): string => JSON.stringify([at, text.replace(/[0-9a-f]{8}[0-9a-f-]{8,}/g, '')]);

// a long text of the application, such as the instructions of the model, may end with what the mapping offers, so its own words are told line by line
const linesOf = ({ at, text }: Reading): readonly Reading[] => text.split('\n').map((line) => ({ at, text: line }));

/**
 * What the application says in its own words: everything it answers for the mapping of no pack, under the same key. A pack may name a type with such a word, and the answer that holds it says nothing of the type.
 */
let ownWords: Promise<ReadonlySet<string>> | undefined;
const ownWordsOf = (): Promise<ReadonlySet<string>> =>
  (ownWords ??= Promise.all(
    ROLES.flatMap((role) => [sweep(SECOND_MAPPING, role, []), askReads(readerOf(SECOND_MAPPING), SYNTHETIC_INTENTS, role, []), assistantReads(readerOf(SECOND_MAPPING), SYNTHETIC_INTENTS, role, []), savedWorkReads(readerOf(SECOND_MAPPING), firstSourceOf(SECOND_MAPPING).entities[0]?.type ?? '', role, []), agentReads(readerOf(SECOND_MAPPING), role, []), pagedReads(readerOf(SECOND_MAPPING), role, []), relatedReads(readerOf(SECOND_MAPPING), role, [])]),
  ).then((swept) => new Set(swept.flat().flatMap((answer) => readingsOf(answer.body).flatMap(linesOf).map(wordedAs)))));

/** The mapping of no pack is its own measure of nothing: its names are invented, so no word of the application is one of them. */
const measureFor = (mapping: MappingModel): Promise<ReadonlySet<string>> => (mapping === SECOND_MAPPING ? Promise.resolve(new Set<string>()) : ownWordsOf());

/**
 * What the mapping rests on a type, by the words that would say so: a pattern, a derived rule or a style rule over the type or a relationship of it is named by what people read, which need not say the type. A word that
 * something else of the mapping also goes by says nothing.
 */
function restingOn(source: SourceModel, type: string): readonly string[] {
  const gone = new Set([type, ...rowsOf(source, type).map((row) => row.type)]);
  const names = (value: unknown): boolean => textsOf(value).some(({ text }) => gone.has(text));
  const said = [
    ...source.presets.map((preset) => ({ rests: names(Object.values(preset.bind)), words: [preset.id, preset.name, ...Object.values(preset.labels)] })),
    ...(source.builtInDefinitions ?? []).map((shipped) => ({ rests: names(shipped.definition), words: [shipped.id, shipped.name, shipped.description] })),
    ...source.derived.map((rule) => ({ rests: names([rule.from, rule.to, rule.via]), words: [rule.id] })),
    ...source.styleRules.map((rule) => ({ rests: rule.appliesTo === type, words: [rule.id, rule.label] })),
  ];
  const stays = new Set(said.filter((each) => !each.rests).flatMap((each) => each.words));
  // an ID of one plain word, as a pattern of cycles may have, is a word anyone writes
  return [...new Set(said.filter((each) => each.rests).flatMap((each) => each.words))].filter((word) => word !== undefined).filter((word) => !stays.has(word) && !/^[a-z]+$/.test(word));
}

/** What of a type an answer holds: its name, its label, the name people read it by or the name of a relationship that ends at it, or a value of its records. What the request itself sent is not counted: an answer may say back what was asked. */
function heldOf(source: SourceModel, type: string, { request, body, location, copied = [] }: Answer, own: ReadonlySet<string>): string[] {
  const entity = source.entities.find((candidate) => candidate.type === type);
  if (entity === undefined) throw new Error('the mapping does not declare the type');
  const sent = new Set([...textsOf(request.body).map((each) => each.text), ...request.url.split(/[/?=&]/), ...copied]);
  const prose = [...proseOf(source, type)].sort((first, second) => second.length - first.length);
  const address: readonly Reading[] = location === undefined ? [] : [{ at: 'location', text: decodeURIComponent(location) }];
  const read = [...readingsOf(body), ...address].filter((each) => !sent.has(each.text));
  const readings = read.map((each) => each.text);
  // JSON inside a text writes a line break as two characters, the second a letter that would join the word after it
  const worded = read.flatMap(linesOf).filter((each) => !own.has(wordedAs(each))).map(({ text }) => prose.reduce((rest, each) => rest.split(each).join(' '), text).replace(/\\+[nrt]/g, ' '));
  const names = [type, entity.label, entity.display.name ?? entity.label, ...rowsOf(source, type).map((row) => row.type), ...restingOn(source, type)].filter((name) => worded.some((text) => wordOf(name).test(text)));
  const marks = mappingGraph(source)
    .marksOf(type)
    .filter((mark) => {
      const said = [...sent].filter((own) => own.includes(mark)).sort((first, second) => second.length - first.length);
      return readings.some((text) => said.reduce((rest, own) => rest.split(own).join(' '), text).includes(mark));
    });
  return [...names, ...marks];
}

/** The kinds of read that answer with records of the source, so with nothing hidden each must show some. */
const SHOWS = ['entity', 'lookup', 'read-refs', 'search', 'type-ahead search', 'expand', 'derived neighbors', 'open', 'edge', 'derived edge', 'paths', 'pattern run', 'template run'];
/** The turns that may end unanswered with nothing hidden: those that ask for the notes and for the typology, which read no element to cite. */
const OF_THE_VIEW_ALONE = ['ai-notes', 'typology'];

/** The kinds that are aimed at one record, so with nothing hidden the answer for each type must hold something of that record. */
const ONE_RECORD = ['entity', 'lookup', 'read-refs', 'search', 'open'];

/** Whether a status is one the read answers with nothing hidden: a new investigation is created, a template is refused from a record of another type than it starts at, and a link without an address opens nothing. */
const answered = ({ request, status }: Answer): boolean =>
  status === 200 || (status === 201 && request.kind === 'open') || (status === 400 && request.kind === 'template run') || ((status === 302 || status === 404) && request.kind === 'source link');

const nameOf = ({ request }: Answer): string => `${request.method} ${request.url} ${JSON.stringify(request.body) ?? ''}`;

// one case drives every read of a source, or a turn for each of them, which takes longer than the default allows
describe.each(MAPPINGS)('the reads of $name', { timeout: 60_000 }, ({ mapping, ask }) => {
  const source = firstSourceOf(mapping);
  const types = source.entities.map((entity) => entity.type);

  it('would show every type’s names and values with nothing hidden, so the sweep can find them', async () => {
    const answers = await sweep(mapping, 'investigator', []);
    const own = await measureFor(mapping);
    const graph = mappingGraph(source);
    expect(answers.filter((answer) => !answered(answer)).map((answer) => `${answer.status} ${nameOf(answer)} ${answer.body}`)).toEqual([]);
    const heldBy = (kind: string, type: string): readonly string[] => answers.filter((answer) => answer.request.kind === kind).flatMap((answer) => heldOf(source, type, answer, own));
    for (const type of types) {
      const found = answers.filter((answer) => answer.request.kind !== 'profile').flatMap((answer) => heldOf(source, type, answer, own));
      expect(found, type).toContain(type);
      expect(graph.marksOf(type).filter((mark) => !found.includes(mark)), type).toEqual([]);
      // the profile is what says every name, so it shows that none of them is left out of the search as the application's own word
      const entity = source.entities.find((candidate) => candidate.type === type);
      const shownAs = entity?.display.name ?? entity?.label;
      const names = [type, entity?.label, shownAs, ...rowsOf(source, type).map((row) => row.type)].filter((name) => name !== undefined);
      expect(names.filter((name) => !heldBy('profile', type).includes(name)), `profile of ${type}`).toEqual([]);
      expect(rowsOf(source, type).map((row) => row.type).filter((name) => !heldBy('degree preview', type).includes(name)), `degree preview of ${type}`).toEqual([]);
      if (rowsOf(source, type).length > 0) expect(heldBy('pattern preview', type), `pattern preview of ${type}`).toContain(shownAs);
      const aimed = (kind: string): readonly Answer[] => answers.filter((answer) => answer.request.kind === kind && `${answer.request.url} ${JSON.stringify(answer.request.body)}`.includes(graph.idOf(type)));
      expect(ONE_RECORD.filter((kind) => !aimed(kind).some((answer) => graph.marksOf(type).some((mark) => answer.body.includes(mark)))), `the reads of one ${type}`).toEqual([]);
    }
    expect(answers.filter((answer) => answer.request.kind === 'pattern validation' && !answer.body.includes('"status":"ok"')).map(nameOf)).toEqual([]);
    const listed = answers.find((answer) => answer.request.kind === 'templates')?.body ?? '';
    expect(templateIdsOf(source).filter((id) => !listed.includes(`"${id}"`))).toEqual([]);
    const marked = (answer: Answer): boolean => answer.status < 300 && readingsOf(answer.body).some((each) => /Q[vr]\d+x/.test(each.text));
    const shown = new Set(answers.filter(marked).map((answer) => answer.request.kind));
    expect(SHOWS.filter((kind) => answers.some((answer) => answer.request.kind === kind) && !shown.has(kind))).toEqual([]);
    // every template answers with records for some type: a read the stand-in source cannot answer would hide nothing and show nothing
    const ran = new Set(answers.filter(marked).map((answer) => answer.request.url));
    expect(templateIdsOf(source).filter((id) => !ran.has(`/v1/templates/${id}/run`))).toEqual([]);
    expect((source.builtInDefinitions ?? []).map(({ id }) => `shipped pattern ${id}`).filter((kind) => !shown.has(kind))).toEqual([]);
    // a link that sends the browser nowhere would send it nowhere when its type is hidden too
    expect(answers.filter((answer) => answer.location !== undefined).map((answer) => answer.request.url)).toEqual(linksOf(source, mappingGraph(source)).filter(({ opens }) => opens).map(({ url }) => url));
  });

  it.each(types)('would show the values of %s in what saved work answers with nothing hidden', async (type) => {
    const answers = await savedWorkReads(readerOf(mapping), type, 'investigator', []);
    const own = await measureFor(mapping);
    expect(answers.filter((answer) => answer.status >= 400).map((answer) => `${answer.status} ${nameOf(answer)} ${answer.body}`)).toEqual([]);
    for (const kind of ['saved investigation', 'oversight', 'saved pattern run', 'export file', 'pack file', 'earlier export file', 'earlier pack file', 'ai notes', 'summarizer input', 'lookup sent']) {
      const found = answers.filter((answer) => answer.request.kind === kind).flatMap((answer) => heldOf(source, type, answer, own));
      // a pattern's answer refers to a record by its key and a lookup sends the key alone, so neither need spell the type
      if (kind !== 'saved pattern run' && kind !== 'lookup sent') expect(found, `${kind}`).toContain(type);
      expect(found.some((held) => mappingGraph(source).marksOf(type).includes(held)), `${kind}`).toBe(true);
    }
  });

  it.each(types)('would name %s in what an extension is handed and in the lists of outside lookups and saved patterns with nothing hidden', async (type) => {
    const answers = await savedWorkReads(readerOf(mapping), type, 'investigator', []);
    const own = await measureFor(mapping);
    for (const kind of ['catalogs', 'lookup destinations', 'saved pattern list']) {
      expect(answers.filter((answer) => answer.request.kind === kind).flatMap((answer) => heldOf(source, type, answer, own)), kind).toContain(type);
    }
  });

  it.runIf(ask !== undefined)('would show each type where Ask is asked with nothing hidden', async () => {
    const answers = await askReads(readerOf(mapping), ask ?? SYNTHETIC_INTENTS, 'investigator', []);
    const own = await measureFor(mapping);
    expect(answers.filter((answer) => answer.status >= 500).map((answer) => `${answer.status} ${nameOf(answer)} ${answer.body}`)).toEqual([]);
    // an intent that answers with a refusal shows nothing, so it would pass the sweep for the wrong reason; a query over a masked property is refused to everyone, as no one may reveal
    expect(answers.filter((answer) => answer.status !== 200 && !answer.body.includes('"file-query-masked"')).map((answer) => `${answer.status} ${answer.request.url} ${answer.body}`)).toEqual([]);
    expect(answers.filter((answer) => answer.body.includes('"nothing-found"')).map((answer) => answer.request.url)).toEqual([]);
    for (const type of types) expect(answers.flatMap((answer) => heldOf(source, type, answer, own)), type).toContain(type);
    expect(answers.filter((answer) => answer.request.kind === 'ask continue').length).toBeGreaterThan(0);
  });

  it('would show each type where the assistant reads, and in what it sends to its model, with nothing hidden', async () => {
    const answers = await assistantReads(readerOf(mapping), ask ?? SYNTHETIC_INTENTS, 'investigator', []);
    // a turn whose read is refused shows nothing; a query over a masked property is refused to everyone, as no one may reveal
    expect(answers.filter((answer) => answer.status !== 200 && !answer.body.includes('"file-query-masked"')).map((answer) => `${answer.status} ${nameOf(answer)} ${answer.body}`)).toEqual([]);
    const own = await measureFor(mapping);
    for (const type of types) {
      const found = answers.filter((answer) => answer.request.kind === 'model input').flatMap((answer) => heldOf(source, type, answer, own));
      expect(found, type).toContain(type);
      expect(mappingGraph(source).marksOf(type).filter((mark) => !found.includes(mark)), type).toEqual([]);
    }
    const asked = answers.filter((answer) => answer.request.kind === 'turn').map((answer) => answer.request.url);
    // a turn the model's words did not survive keeps no words in the thread, so most turns must end answered or the thread would have nothing to hide
    // a query that reads a masked property is refused to everyone, so its tool gives nothing
    const masked = answers.filter((answer) => answer.request.kind === 'turn' && answer.body.includes('"file-query-masked"')).map((answer) => answer.request.url.replace(/^.*#\d+-/, ''));
    expect(answers.filter((answer) => answer.request.kind === 'tools that gave nothing').map((answer) => z.array(z.string()).parse(JSON.parse(answer.body)).filter((tool) => !masked.includes(tool)))).toEqual([[]]);
    expect(answers.some((answer) => answer.request.kind.endsWith('screening') && answer.status === 200)).toBe(source.entities.some((entity) => entity.screening !== undefined));
    expect(answers.filter((answer) => answer.request.kind === 'turn' && !answer.body.includes('"status":"answered"') && !answer.body.includes('"file-query-masked"')).map((answer) => answer.request.url.replace(/^.*#\d+-/, '')).filter((tools) => !OF_THE_VIEW_ALONE.includes(tools))).toEqual([]);
    const kept = answers.filter((answer) => answer.request.kind === 'thread').flatMap((answer) => types.filter((type) => heldOf(source, type, answer, own).length > 0));
    expect(types.filter((type) => !kept.includes(type))).toEqual([]);
    expect(Object.keys(intentsOf(ask ?? SYNTHETIC_INTENTS)).filter((intent) => !asked.some((url) => url.endsWith(`-${intent}`)))).toEqual([]);
  });

  it('would show the types its patterns match on where the agent looks, with nothing hidden', async () => {
    const answers = await agentReads(readerOf(mapping), 'investigator', []);
    const own = await measureFor(mapping);
    // a list already saved is not saved again
    expect(answers.filter((answer) => answer.status >= 400 && !answer.body.includes('"already-saved"')).map((answer) => `${answer.status} ${nameOf(answer)} ${answer.body}`)).toEqual([]);
    const found = new Set(answers.flatMap((answer) => types.filter((type) => heldOf(source, type, answer, own).length > 0)));
    const matched = new Set(source.presets.flatMap((preset) => Object.values(preset.bind)));
    expect(types.filter((type) => matched.has(type) && !found.has(type))).toEqual([]);
    const listed = answers.filter((answer) => answer.request.kind.startsWith('earlier saved list'));
    expect(source.presets.map((preset) => preset.name).filter((name) => !listed.some((answer) => answer.body.includes(name)))).toEqual([]);
  });

  it('would show each type on the later pages of a search with nothing hidden', async () => {
    const answers = await pagedReads(readerOf(mapping), 'investigator', []);
    const own = await measureFor(mapping);
    expect(answers.filter((answer) => answer.status >= 400).map((answer) => `${answer.status} ${nameOf(answer)} ${answer.body}`)).toEqual([]);
    const later = answers.filter((answer) => answer.request.kind === 'more results');
    for (const type of pagedTypes(source)) expect(later.flatMap((answer) => heldOf(source, type, answer, own)), type).toContain(type);
  });

  it('would name the relationship a related search hit was found by, with nothing hidden', async () => {
    const answers = await relatedReads(readerOf(mapping), 'investigator', []);
    expect(answers.filter((answer) => answer.status >= 400).map((answer) => `${answer.status} ${nameOf(answer)} ${answer.body}`)).toEqual([]);
    expect(answers.flatMap((answer) => answer.body.match(/"context":\{"relationshipType"/g) ?? []).length).toBeGreaterThanOrEqual(valueLinksOf(source).length);
  });

  describe.each(ROLES)('as %s', (role) => {
    it.each(types)('hold nothing of %s beside a search hit where it is hidden', async (type) => {
      const answers = await relatedReads(readerOf(mapping), role, [type]);
      const own = await measureFor(mapping);
      expect(answers.filter((answer) => answer.status >= 500).map((answer) => `${answer.status} ${nameOf(answer)} ${answer.body}`)).toEqual([]);
      expect(answers.flatMap((answer) => heldOf(source, type, answer, own).map((held) => `${held} in ${nameOf(answer)}: ${answer.body}`))).toEqual([]);
      expect(answers.filter((answer) => answer.status === 200).length).toBe(types.length);
    });

    it.each(types)('hold nothing of %s on the later pages of a search where it is hidden', async (type) => {
      const answers = await pagedReads(readerOf(mapping), role, [type]);
      const own = await measureFor(mapping);
      expect(answers.filter((answer) => answer.status >= 500).map((answer) => `${answer.status} ${nameOf(answer)} ${answer.body}`)).toEqual([]);
      expect(answers.flatMap((answer) => heldOf(source, type, answer, own).map((held) => `${held} in ${nameOf(answer)}: ${answer.body}`))).toEqual([]);
      expect(answers.filter((answer) => answer.request.kind === 'more results' && answer.status === 200).length).toBeGreaterThanOrEqual(pagedTypes(source).some((each) => each !== type) ? 1 : 0);
    });

    it.each(types)('hold nothing of %s in what an agent run answers where it is hidden', async (type) => {
      const answers = await agentReads(readerOf(mapping), role, [type]);
      const own = await measureFor(mapping);
      expect(answers.filter((answer) => answer.status >= 500).map((answer) => `${answer.status} ${nameOf(answer)} ${answer.body}`)).toEqual([]);
      expect(answers.flatMap((answer) => heldOf(source, type, answer, own).map((held) => `${held} in ${nameOf(answer)}: ${answer.body}`))).toEqual([]);
      const served = (kind: string): number => answers.filter((answer) => answer.request.kind.startsWith(kind) && answer.status === 200).length;
      // the lists saved before the type was hidden are still shown, so what they keep is what the sweep reads
      expect([served('agent result'), served('earlier saved list'), served('saved list')]).toEqual(role === 'viewer' ? [0, 0, 0] : [types.length - 1, types.length - 1, types.length - 1]);
    });

    it.each(types)('hold nothing of %s in what the assistant answers, keeps and sends to its model where it is hidden', async (type) => {
      const answers = await assistantReads(readerOf(mapping), ask ?? SYNTHETIC_INTENTS, role, [type]);
      const own = await measureFor(mapping);
      expect(answers.filter((answer) => answer.status >= 500).map((answer) => `${answer.status} ${nameOf(answer)} ${answer.body}`)).toEqual([]);
      expect(answers.flatMap((answer) => heldOf(source, type, answer, own).map((held) => `${held} in ${nameOf(answer)}: ${answer.body}`))).toEqual([]);
      // the turns still ran over what stays, and the thread was served; a viewer takes no turn
      const read = answers.filter((answer) => answer.request.kind === 'read results');
      const reached = types.filter((other) => read.some((answer) => mappingGraph(source).marksOf(other).some((mark) => answer.body.includes(mark))));
      expect(reached).toEqual(role === 'viewer' ? [] : types.filter((other) => other !== type));
      expect(answers.filter((answer) => answer.request.kind === 'thread' && answer.status === 200 && answer.body.includes('this is in view.')).length).toBe(role === 'viewer' ? 0 : 1);
      // an answer kept from before the type was hidden is drawn, and swept, where the person's version moved by its count of grants alone, and is withheld as made under other access where it did not
      const judged = answers.filter((answer) => answer.request.kind === 'earlier turns judged').flatMap((answer) => z.array(z.number()).parse(JSON.parse(answer.body)));
      expect(judged.length > 0).toBe(role !== 'viewer' && source.relationships.some((row) => row.from !== type && row.to !== type));
      // a screening made before the type was hidden is asked for again: what it serves of what it kept is swept above, and where it was made under other access it is not found
      const screens = role !== 'viewer' && source.entities.some((entity) => entity.type !== type && entity.screening !== undefined);
      const earlier = answers.filter((answer) => answer.request.kind === 'earlier screening');
      expect(earlier.length > 0 || !screens).toBe(true);
      expect(earlier.filter((answer) => answer.status !== 200 && answer.status !== 404)).toEqual([]);
    });

    it.each(types)('hold nothing of %s in what Ask answers where it is hidden', async (type) => {
      // a pack that ships no intent has nothing Ask can answer
      const answers = ask === undefined ? [] : await askReads(readerOf(mapping), ask, role, [type]);
      const own = await measureFor(mapping);
      expect(answers.filter((answer) => answer.status >= 500).map((answer) => `${answer.status} ${nameOf(answer)} ${answer.body}`)).toEqual([]);
      expect(answers.flatMap((answer) => heldOf(source, type, answer, own).map((held) => `${held} in ${nameOf(answer)}: ${answer.body}`))).toEqual([]);
      const served = answers.filter((answer) => answer.status === 200 && types.some((other) => other !== type && answer.body.includes(mappingGraph(source).idOf(other))));
      expect(served.length > 0).toBe(role !== 'viewer' && ask !== undefined);
    });

    it.each(types)('hold nothing of %s in what work saved before it was hidden now answers', async (type) => {
      const answers = await savedWorkReads(readerOf(mapping), type, role, [type]);
      const own = await measureFor(mapping);
      expect(answers.filter((answer) => answer.status >= 500).map((answer) => `${answer.status} ${nameOf(answer)} ${answer.body}`)).toEqual([]);
      expect(answers.flatMap((answer) => heldOf(source, type, answer, own).map((held) => `${held} in ${answer.request.kind}: ${nameOf(answer)}: ${answer.body}`)), 'what saved work answers of the hidden type').toEqual([]);
      const served = new Set(answers.filter((answer) => answer.status < 300).map((answer) => answer.request.kind));
      // an approval made before the type was hidden is sent where the version still allows what it allowed then, and otherwise lapses and sends nothing
      const lapsed = answers.some((answer) => answer.request.kind === 'approved lookup' && answer.status === 409 && answer.body.includes('lookup-approval-expired'));
      const made = role !== 'viewer' ? ['visible export', 'export file', 'visible capture', 'pack file', 'pack list', 'investigation pack list', 'ai notes', 'visible summary', 'summarizer input', 'lookup preview', ...(lapsed ? [] : ['approved lookup', 'lookup sent'])] : [];
      expect(lapsed && served.has('lookup sent'), 'a lapsed approval sends nothing').toBe(false);
      expect(['saved investigation', 'oversight', 'oversight list', 'saved pattern list', 'catalogs', 'source test', 'lookup destinations', ...made].filter((kind) => !served.has(kind))).toEqual([]);
      // what was made before the type was hidden is refused as it stands, and not rebuilt around what is hidden
      expect(['earlier export file', 'earlier pack', 'earlier pack file', 'earlier summary pasted'].filter((kind) => served.has(kind))).toEqual([]);
    });

    it.each(types)('hold no name, label, relationship type or value of %s where it is hidden', async (type) => {
      const answers = await sweep(mapping, role, [type]);
      const own = await measureFor(mapping);
      expect(answers.filter((answer) => answer.status >= 500).map((answer) => `${answer.status} ${nameOf(answer)}`)).toEqual([]);
      expect(answers.flatMap((answer) => heldOf(source, type, answer, own).map((held) => `${held} in ${nameOf(answer)}: ${answer.body}`))).toEqual([]);
      // the record a link of a relationship opens is in the request, so the address alone would not tell that the link was opened
      expect(answers.filter((answer) => answer.location !== undefined).map((answer) => answer.request.url)).toEqual(linksOf(source, mappingGraph(source)).filter(({ types: opened, opens }) => opens && !opened.includes(type)).map(({ url }) => url));
      // the sweep reached the types that stay: an application that answered nothing would hold nothing
      expect(answers.filter((answer) => answer.status === 200).length).toBeGreaterThan(types.length);
    });
  });
});

describe('the stand-in source', () => {
  it('was asked nothing it does not answer', () => {
    // a read it cannot answer shows nothing whether or not a type is hidden
    expect([...unanswered]).toEqual([]);
  });
});

describe('a pack that is added', () => {
  it('joins the sweep by being a folder beside the others', () => {
    const root = mkdtempSync(join(tmpdir(), 'nbx-packs-added-'));
    try {
      const shipped = packsIn(PACKS_ROOT)[0] ?? '';
      cpSync(join(PACKS_ROOT, shipped), join(root, 'added'), { recursive: true });
      expect(packsUnder(root).map(({ name }) => name)).toEqual(['the added pack']);
      expect(packsUnder(root)[0]?.mapping).toEqual(packMapping(PACKS_ROOT, shipped));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
