import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createEnterpriseExtension, createInlineCheckRunner, createMemoryAssistantPendingStore, createMemoryAssistantRunStore, createMemoryAssistantThreadStore } from '@neburyx/ee-ask';
import { entityViewKey, openInvestigationResponseSchema } from '@neburyx/contracts';
import { z } from 'zod';
import { fileQueryDepsOf } from '../gate/file-query.js';
import type { SourceModel } from '../mapping/model.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { askFolderFor, entitiesOf, type AskIntents } from './ask-reads.js';
import { startTurnModel, typologyFile } from './assistant-turns.js';
import { mappingGraph, type MappingGraph } from './mapping-graph.js';
import type { Answer, Reader } from './saved-work-reads.js';
import { startSearchApp } from './search-app.js';
import { parseScreeningList } from '@neburyx-kit/screening';
import { fixtureList } from './watchlists.js';
import { createWatchlistRegistry } from '../watchlists/registry.js';

const toolsSchema = z.object({ tools: z.array(z.object({ name: z.string() })).optional() });

const blockSchema = z.object({ type: z.string(), id: z.string().optional(), name: z.string().optional(), tool_use_id: z.string().optional(), is_error: z.boolean().optional(), content: z.unknown().optional() });

const messagesSchema = z.object({ messages: z.array(z.object({ content: z.union([z.string(), z.array(blockSchema)]) })) });

interface Call {
  readonly tool: string;
  readonly values: Readonly<Record<string, unknown>>;
}

/** The calls that need no earlier read and that the router does not name: they are asked about the view. */
const OF_THE_VIEW = ['view', 'ai-notes', 'typology'];

/**
 * The replies of one turn, as the stand-in of the model takes them: the route, the reads, the end and the answer. A read of the source is the router's own first choice, which is how a turn is offered the reads; after
 * its first request the stand-in passes over one reply at each request, hence the fillers.
 */
function scriptOf([first, ...rest]: readonly Call[]): readonly string[] {
  if (first === undefined) throw new Error('a turn asks for something');
  const step = (call: Call): string => JSON.stringify({ tool: call.tool, values: call.values });
  // a sentence with no name or figure, so it stands on the line it cites: a line of the view is keyed n1, one of a read r1
  const answer = JSON.stringify({ blocks: [{ kind: 'sentences', sentences: [{ text: 'this is in view.', cites: [first.tool === 'view' ? 'n1' : 'r1'] }] }] });
  const filled = (steps: readonly string[]): readonly string[] => steps.flatMap((each, at) => (at === 0 ? [each] : ['-', each]));
  if (OF_THE_VIEW.includes(first.tool)) return ['{"route":"view"}', ...filled([...[first, ...rest].map(step), '{"done":true}']), answer];
  const [next, ...later] = [...rest.map(step), '{"done":true}'];
  return [JSON.stringify({ route: 'ask', intent: first.tool, entities: first.values }), next ?? '', '-', ...filled(later).flatMap((each, at) => (at === 0 ? ['-', each] : [each])), answer];
}

const toolNamesOf = (sent: string): readonly string[] => toolsSchema.parse(JSON.parse(sent)).tools?.map((tool) => tool.name) ?? [];

/** What the tools gave a model, by the tool: a call that was refused or that was not there gave it nothing. */
function ranIn(sent: string): readonly { readonly tool: string; readonly given: string }[] {
  const blocks = messagesSchema.parse(JSON.parse(sent)).messages.flatMap((message) => (typeof message.content === 'string' ? [] : message.content));
  const names = new Map(blocks.flatMap((block) => (block.type === 'tool_use' && block.id !== undefined ? [[block.id, block.name ?? '']] : [])));
  return blocks.flatMap((block) => {
    if (block.type !== 'tool_result' || block.is_error === true || /"status\\*":\\*"refused|This tool is not available now\./.test(JSON.stringify(block.content))) return [];
    return [{ tool: names.get(block.tool_use_id ?? '') ?? '', given: JSON.stringify(block.content) }];
  });
}

const threadSchema = z.object({ turns: z.array(z.object({ seq: z.number(), answer: z.unknown().optional(), accessChanged: z.boolean().optional() })) });

const screeningsOf = (body: string): readonly string[] => [...new Set([...body.matchAll(/"screeningId":"([0-9a-f-]{36})"/g)].map((match) => match[1] ?? ''))];

function screeningList() {
  const list = parseScreeningList(fixtureList());
  if (!list.ok) throw new Error('the fixture is a list');
  return list.value;
}

/** Every read a turn can make of the types a person may read, with the ID of a record of each: a model that was never told of a type cannot name it. */
function callsOf(source: SourceModel, graph: MappingGraph, hidden: ReadonlySet<string>): readonly (readonly Call[])[] {
  const seen = (type: string): boolean => !hidden.has(type);
  const of = (entityType: string) => ({ entityType, stableId: graph.idOf(entityType) });
  const types = source.entities.map((entity) => entity.type).filter(seen);
  const rows = source.relationships.filter((row) => seen(row.from) && seen(row.to));
  const far = (from: string, to: string): string => graph.idOf(to, from === to ? 2 : 1);
  return [
    ...types.flatMap((type) => [{ tool: 'entity', values: of(type) }, { tool: 'degree-preview', values: of(type) }, { tool: 'search', values: { entityType: type, text: graph.idOf(type) } }].map((call) => [call])),
    ...rows.flatMap((row) => {
      const expand = { tool: 'expand', values: { ...of(row.from), neighborType: row.to } };
      return [
        [expand],
        [{ tool: 'expand', values: { ...of(row.to), neighborType: row.from } }],
        [{ tool: 'shared-attribute', values: { ...of(row.from), attributeType: row.to, via: row.type } }],
        [{ tool: 'linked-entities', values: { ...of(row.from), targetType: row.to, via: row.type } }],
        [{ tool: 'shortest-paths', values: { fromType: row.from, fromId: graph.idOf(row.from), toType: row.to, toId: far(row.from, row.to), relType: row.type } }],
        // what reads and works over the elements an earlier read of the turn brought
        [expand, { tool: 'get_elements', values: { keys: ['r1', 'r2'] } }],
        [expand, { tool: 'find_cycles', values: {} }, { tool: 'rank_and_group', values: {} }],
        [expand, { tool: 'shared_identifiers', values: { basis: 'both' } }],
        [expand, { tool: 'screen_list', values: { elements: ['r1', 'r2'] } }],
      ];
    }),
    ...source.derived.filter((rule) => seen(rule.from) && seen(rule.to)).flatMap((rule) => [
      [{ tool: 'derived-rule-run', values: { ...of(rule.from), ruleId: rule.id } }],
      [{ tool: 'derived-edge-support', values: { ruleId: rule.id, fromType: rule.from, fromId: graph.idOf(rule.from), toType: rule.to, toId: far(rule.from, rule.to) } }],
    ]),
    [{ tool: 'ai-notes', values: {} }],
    [{ tool: 'typology', values: {} }],
  ];
}

/**
 * Turns of the assistant over a mapping as `role` with `hidden` hidden: one turn for each read the model may ask for, through a stand-in of the model service. Some turns are taken before anything is hidden, so the
 * thread and the screenings they leave are read once it is. The answers are those of the turns, the screenings and the kept thread, everything the application sent to the model, what the reads gave it, and, with nothing hidden, the offered tools that gave the model nothing in any turn.
 */
export async function assistantReads(reader: Reader, asked: AskIntents, role: Principal['role'], hidden: readonly string[]): Promise<readonly Answer[]> {
  const [source] = reader.mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const graph = mappingGraph(source);
  const gone = new Set(hidden);
  const { folder, intents } = askFolderFor(asked, source.id);
  // the operator's own list of questions is sent to the model as written, whoever asks (docs/ai-preview.md), so what it names says nothing of what the application hides
  const written = JSON.stringify(readFileSync(join(folder, source.id, 'classification.md'), 'utf8')).slice(1, -1);
  const model = await startTurnModel();
  const runStore = createMemoryAssistantRunStore({ epochOf: (investigationId, userId) => threadStore.epochOf(investigationId, userId) });
  const threadStore = createMemoryAssistantThreadStore({ blankRunText: (investigationId, userId) => runStore.blankText(investigationId, userId) });
  const extension = createEnterpriseExtension({ checks: createInlineCheckRunner(), modelBaseUrl: model.baseUrl, assistantRunStore: () => runStore, assistantThreadStore: () => threadStore, assistantPendingStore: () => createMemoryAssistantPendingStore() });
  // a turn's record is written at once, with no queue to wait for before the thread is read
  extension.attachRecordQueue?.({ enqueue: (job) => void job.write() });
  const env = { NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: folder, NEBURYX_ASK_MAX_RETRIES: '0', NEBURYX_ASSISTANT_TYPOLOGY_FILE: typologyFile() };
  const outcome = await extension.configure?.({}, env, { sourceIds: [source.id], features: { ask: false, summary: false, assistant: true } });
  if (outcome?.ok !== true) throw new Error(`the assistant was not configured: ${JSON.stringify(outcome)}`);
  const stores = extension.openStores?.({ databaseUrl: 'postgres://app@db.example.test:5432/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => randomUUID(), onConnectionError: () => undefined });
  const audit = { record: () => Promise.resolve() };
  extension.attachAudit?.(audit);
  extension.attachDurableAudit?.(audit);
  const state: { hidden: readonly string[]; person: Principal } = { hidden: [], person: reader.personOf(role) };
  const policy = reader.hiding(() => state.hidden);
  const seams = { ...communitySeams(), policy, audit, principals: { resolve: () => Promise.resolve(state.person) } };
  // one person takes more turns here in a minute than a source allows by default
  const mapping = { ...reader.mapping, sources: [{ ...source, budgets: { ...source.budgets, requestsPerMinute: 100_000 } }] };
  const rig = await startSearchApp({ mapping, respond: graph.respond, policy, declaredTypesOf: reader.declaredTypesOf, audit, fileQueries: fileQueryDepsOf(() => extension.askFolder?.()), appOptions: { extension, previewOn: true, seams, watchlists: createWatchlistRegistry([{ list: screeningList(), sha256: 'c'.repeat(64) }], new Date('2026-01-15T00:00:00.000Z')) } });
  await rig.store.syncSources(mapping.sources);

  const start = source.entities.find((entity) => !gone.has(entity.type))?.type ?? '';
  const ref = { sourceId: source.id, entityType: start, stableId: graph.idOf(start) };
  const opened = await rig.app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: source.id, entity: ref } });
  // a viewer may not open one, and is refused a turn by the feature before the investigation is looked at
  const investigationId = opened.statusCode < 300 ? openInvestigationResponseSchema.parse(opened.json()).investigation.id : '0192f000-0000-7000-8000-00000000aaaa';
  const answers: Answer[] = [];
  const offered = new Set<string>();
  const ran = new Set<string>();
  const screenings: string[] = [];
  let at = 0;
  const turn = async (calls: readonly Call[], kept = true): Promise<void> => {
    model.reset();
    model.replies.push(...scriptOf(calls));
    const body = { sourceId: source.id, investigationId, message: 'What is there to see?', viewElementKeys: [entityViewKey(ref)] };
    const response = await rig.app.inject({ method: 'POST', url: '/v1/assistant/turns', payload: body });
    for (const tool of model.requests.flatMap(toolNamesOf)) offered.add(tool);
    const given = model.requests.flatMap(ranIn);
    for (const { tool } of given) ran.add(tool);
    screenings.push(...screeningsOf(response.body));
    const names = calls.map((call) => call.tool).join('-');
    if (kept) {
      answers.push({ request: { kind: 'turn', method: 'POST', url: `/v1/assistant/turns#${at}-${names}`, body: { ...body, calls } }, status: response.statusCode, body: response.body });
      answers.push({ request: { kind: 'read results', method: 'POST', url: `/results#${at}-${names}`, body: { calls } }, status: 200, body: JSON.stringify(given.map((each) => each.given)) });
      answers.push(...model.requests.map((sent, n) => ({ request: { kind: 'model input', method: 'POST' as const, url: `/model#${at}-${names}-${n}`, body: { calls } }, status: 200, body: sent.split(written).join(' ') })));
    }
    at += 1;
  };

  // taken while nothing is hidden, so what they name is what was seen then: only what is read of them afterwards counts
  for (const row of source.relationships) {
    const expand = { tool: 'expand', values: { entityType: row.from, stableId: graph.idOf(row.from), neighborType: row.to } };
    await turn([expand, { tool: 'screen_list', values: { elements: ['r1', 'r2'] } }], false);
  }
  const before = { turns: at, screenings: new Set(screenings) };
  state.hidden = hidden;
  if (hidden.length > 0) state.person = { ...state.person, grantsVersion: 2 };

  await turn([{ tool: 'view', values: {} }]);
  // a model names only the tools it is offered now; one it was not would be echoed back to it in its own words
  const first = new Set(model.requests.flatMap(toolNamesOf));
  const asks = Object.entries(intents).flatMap(([tool, intent]) => (first.has(tool) ? [[{ tool, values: entitiesOf(graph, intent) }]] : []));
  for (const calls of [...callsOf(source, graph, gone), ...asks]) await turn(calls.filter((call) => call.tool !== 'screen_list' || first.has(call.tool)));
  for (const screeningId of new Set(screenings)) {
    const url = `/v1/assistant/investigations/${investigationId}/screenings/${screeningId}`;
    const read = await rig.app.inject({ method: 'GET', url: `/v1/investigations/${investigationId}/screenings/${screeningId}?mask=false` });
    answers.push({ request: { kind: before.screenings.has(screeningId) ? 'earlier screening' : 'screening', method: 'GET', url }, status: read.statusCode, body: read.body });
  }
  const chats = await rig.app.inject({ method: 'GET', url: '/v1/assistant/threads' });
  answers.push({ request: { kind: 'chats', method: 'GET', url: '/v1/assistant/threads' }, status: chats.statusCode, body: chats.body });
  const lookup = { investigationIds: [investigationId] };
  const found = await rig.app.inject({ method: 'POST', url: '/v1/assistant/threads/lookup', payload: lookup });
  answers.push({ request: { kind: 'chat lookup', method: 'POST', url: '/v1/assistant/threads/lookup', body: lookup }, status: found.statusCode, body: found.body });
  const thread = `/v1/assistant/investigations/${investigationId}/thread`;
  const kept = await rig.app.inject({ method: 'GET', url: thread });
  answers.push({ request: { kind: 'thread', method: 'GET', url: thread }, status: kept.statusCode, body: kept.body });
  const judged = kept.statusCode === 200 ? threadSchema.parse(kept.json()).turns.filter((each) => each.seq <= before.turns && (each.answer !== undefined || each.accessChanged === true)) : [];
  answers.push({ request: { kind: 'earlier turns judged', method: 'GET', url: thread }, status: 200, body: JSON.stringify(judged.map((each) => each.seq)) });
  // `answer` is how a model ends a turn, not a read it asks for
  if (hidden.length === 0) answers.push({ request: { kind: 'tools that gave nothing', method: 'GET', url: '/offered' }, status: 200, body: JSON.stringify([...offered].filter((tool) => tool !== 'answer' && !ran.has(tool))) });

  await rig.app.close();
  await stores?.close();
  await model.close();
  rmSync(folder, { recursive: true, force: true });
  return answers;
}
