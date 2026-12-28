import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readClassification, type AskClassifier } from '@neburyx/contracts';
import { z } from 'zod';
import { fileQueryDepsOf } from '../gate/file-query.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { makeAskFolder } from './ask-folder.js';
import { configuredWith } from './demo-packs.js';
import { mappingGraph, type MappingGraph } from './mapping-graph.js';
import type { Answer, Reader } from './saved-work-reads.js';
import { startSearchApp } from './search-app.js';

const intentsSchema = z.record(z.string(), z.object({ parameters: z.array(z.string()), template: z.string().optional(), settings: z.unknown().optional(), query: z.string().optional() }));
type Intent = z.infer<typeof intentsSchema>[string];

/** Where the intents of an Ask folder come from: the folder a mapping ships with, or intents written for it. */
export type AskIntents = { readonly folder: string } | { readonly intents: z.infer<typeof intentsSchema> };

/** The entity types a setting takes each parameter for: the type beside a `stableId` that names it, else the first type of the settings that hold it. */
function typesOfParameters(settings: unknown, found: Map<string, string> = new Map()): Map<string, string> {
  if (Array.isArray(settings)) for (const each of settings) typesOfParameters(each, found);
  if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) return found;
  const read = z.object({ entityType: z.string().optional(), stableId: z.string().optional(), entityTypes: z.array(z.string()).optional(), text: z.string().optional() }).safeParse(settings);
  if (read.success) {
    const { entityType, stableId, entityTypes, text } = read.data;
    if (stableId?.startsWith('$') === true && entityType !== undefined) found.set(stableId.slice(1), entityType);
    if (text?.startsWith('$') === true && entityTypes?.[0] !== undefined) found.set(text.slice(1), entityTypes[0]);
  }
  for (const each of Object.values(settings)) typesOfParameters(each, found);
  return found;
}

/** The value of each parameter of an intent: the ID of a record of the type it takes, a second record of the type for the next parameter of the same type. */
export function entitiesOf(graph: MappingGraph, intent: Intent): Readonly<Record<string, string>> {
  const types = typesOfParameters(intent.settings);
  const taken = new Map<string, number>();
  return Object.fromEntries(
    intent.parameters.map((parameter) => {
      const type = types.get(parameter);
      const nth = (taken.get(type ?? '') ?? 0) + 1;
      taken.set(type ?? '', nth);
      return [parameter, type === undefined ? graph.records[0]?.stableId ?? '' : graph.idOf(type, nth === 1 ? 1 : 2)];
    }),
  );
}

/** A copy of the intents as the Ask folder of one source, the way an operator lays it out; the caller removes it. */
export function askFolderFor(asked: AskIntents, sourceId: string): { readonly folder: string; readonly intents: Readonly<Record<string, Intent>> } {
  if (!('folder' in asked)) return { folder: makeAskFolder([sourceId], asked.intents), intents: asked.intents };
  const folder = mkdtempSync(join(tmpdir(), 'nbx-packs-ask-'));
  mkdirSync(join(folder, sourceId));
  cpSync(asked.folder, join(folder, sourceId), { recursive: true });
  return { folder, intents: intentsOf(asked) };
}

export const intentsOf = (asked: AskIntents): Readonly<Record<string, Intent>> => ('folder' in asked ? intentsSchema.parse(JSON.parse(readFileSync(join(asked.folder, 'intents.json'), 'utf8'))) : asked.intents);

const heldSchema = z.object({ answered: z.object({ intent: z.string(), entities: z.record(z.string(), z.unknown()), continueToken: z.string() }) });

/** Every intent of a mapping's Ask folder, asked as `role` with `hidden` hidden: the classifier is a stand-in that names the intent and gives it records of the source. */
export async function askReads(reader: Reader, asked: AskIntents, role: Principal['role'], hidden: readonly string[]): Promise<readonly Answer[]> {
  const [source] = reader.mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const graph = mappingGraph(source);
  const { folder, intents } = askFolderFor(asked, source.id);
  const { extension, outcome } = await configuredWith(folder, [source.id]);
  if (outcome?.ok !== true) throw new Error(`the Ask folder was not taken: ${JSON.stringify(outcome)}`);
  const audit = { record: () => Promise.resolve() };
  extension.attachDurableAudit?.(audit);
  let next = '';
  const classifier: AskClassifier = {
    availability: () => ({ available: true }),
    classify: () => {
      const intent = intents[next];
      const read = readClassification(JSON.stringify({ intent: next, entities: intent === undefined ? {} : entitiesOf(graph, intent) }), Object.keys(intents));
      if (!read.ok) return Promise.resolve({ ok: false, cause: read.cause });
      return Promise.resolve(read.intent === null ? { ok: false, cause: 'no-intent' } : { ok: true, intent: read.intent, entities: read.entities });
    },
  };
  const person = reader.personOf(role);
  const policy = reader.hiding(() => hidden);
  const seams = { ...communitySeams(), policy, audit, principals: { resolve: () => Promise.resolve(person) }, askClassifier: classifier };
  let respond = graph.respond;
  // the questions are asked twice here in a minute
  const mapping = { ...reader.mapping, sources: [{ ...source, budgets: { ...source.budgets, requestsPerMinute: 100_000 } }] };
  const rig = await startSearchApp({ mapping, respond: (call) => respond(call), policy, declaredTypesOf: reader.declaredTypesOf, audit, fileQueries: fileQueryDepsOf(() => extension.askFolder?.()), appOptions: { extension, previewOn: true, seams } });
  await rig.store.syncSources(mapping.sources);

  const answers: Answer[] = [];
  const send = async (kind: string, url: string, sent: string, body: Record<string, unknown>) => {
    const response = await rig.app.inject({ method: 'POST', url, payload: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    answers.push({ request: { kind, method: 'POST', url: sent, body }, status: response.statusCode, body: response.body });
    return response;
  };
  const question = { sourceId: source.id, question: 'What is there to see?' };
  for (const intent of Object.keys(intents)) {
    next = intent;
    await send('ask', '/v1/ask', `/v1/ask#${intent}`, question);
  }
  // again over a source too crowded to answer at once: an answer then stops, and is read to the end when the person continues it
  respond = mappingGraph(source, { crowded: true }).respond;
  for (const intent of Object.keys(intents)) {
    next = intent;
    const stopped = heldSchema.safeParse((await send('ask', '/v1/ask', `/v1/ask#crowded-${intent}`, question)).json());
    if (stopped.success) await send('ask continue', '/v1/ask/continue', `/v1/ask/continue#${intent}`, { sourceId: source.id, ...stopped.data.answered });
  }
  await rig.app.close();
  rmSync(folder, { recursive: true, force: true });
  return answers;
}

/** The folder of the intents a pack ships, or undefined for a pack that has none. */
export function askFolderOf(packFolder: string): AskIntents | undefined {
  return existsSync(join(packFolder, 'ask', 'intents.json')) ? { folder: join(packFolder, 'ask') } : undefined;
}
