import { z } from 'zod';
import { communitySeams } from '../seams/community-seams.js';
import type { SourceModel } from '../mapping/model.js';
import type { Principal } from '../seams/seams.js';
import { mappingGraph, sharedBy, valueLinksOf } from './mapping-graph.js';
import type { Answer, Reader } from './saved-work-reads.js';
import { startSearchApp } from './search-app.js';

/** The pages followed for one group, which is more than the records the stand-in source holds give. */
const MOST_PAGES = 10;

const cursorSchema = z.object({ nextCursor: z.string().optional() });
const searchedSchema = z.object({ exactNextCursor: z.string().optional(), related: cursorSchema.optional(), evidence: cursorSchema.optional(), startsWith: cursorSchema.optional() });

/** The entity types whose two records can hold a value alike that a search finds them by; another type has one record for a value, and no second page. */
export const pagedTypes = (source: SourceModel): readonly string[] => source.entities.filter((entity) => sharedBy(entity).length > 0).map((entity) => entity.type);

/**
 * The pages of a search past the first, over a source that gives one record a page, as `role` with `hidden` hidden. They are followed twice: from cursors given while nothing was hidden, which the person may still hold,
 * and from those of a search made once it is.
 */
export async function pagedReads(reader: Reader, role: Principal['role'], hidden: readonly string[]): Promise<readonly Answer[]> {
  const [source] = reader.mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const graph = mappingGraph(source, { alike: true });
  const state: { hidden: readonly string[] } = { hidden: [] };
  const person = reader.personOf(role);
  const policy = reader.hiding(() => state.hidden);
  const mapping = { ...reader.mapping, sources: [{ ...source, budgets: { ...source.budgets, maxPage: 1, requestsPerMinute: 100_000 } }] };
  const rig = await startSearchApp({ mapping, respond: graph.respond, policy, declaredTypesOf: reader.declaredTypesOf, appOptions: { seams: { ...communitySeams(), policy, principals: { resolve: () => Promise.resolve(person) } } } });
  const answers: Answer[] = [];
  const send = async (kind: string, url: string, body: Record<string, unknown>) => {
    const response = await rig.app.inject({ method: 'POST', url, payload: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    answers.push({ request: { kind, method: 'POST', url, body }, status: response.statusCode, body: response.body });
    return response;
  };

  // the values that two records of a type, or two relationships of a row, hold alike, so one record a page leaves a next page; an ID is one record's own
  const shared = (id: string, properties: readonly string[]) => [...new Set(properties)].map((property) => ({ text: `${id.slice(0, -1)}-alike-${property}` }));
  const texts = [
    ...source.entities.flatMap((entity) => shared(graph.idOf(entity.type), sharedBy(entity))),
    ...source.relationships.flatMap((row, at) => (row.stableId === undefined ? [] : shared(graph.relationshipIdOf(at), row.evidence))),
  ];
  const search = async (asked: (typeof texts)[number]) => {
    const response = await send('search', '/v1/search/entities', { sourceId: source.id, ...asked });
    const read = response.statusCode === 200 ? searchedSchema.parse(response.json()) : {};
    return { text: asked.text, cursors: { exact: read.exactNextCursor, related: read.related?.nextCursor, evidence: read.evidence?.nextCursor, startsWith: read.startsWith?.nextCursor } };
  };
  const follow = async (kind: string, { text, cursors }: Awaited<ReturnType<typeof search>>) => {
    for (const [group, first] of Object.entries(cursors)) {
      let cursor = first;
      for (let page = 0; cursor !== undefined && page < MOST_PAGES; page += 1) {
        const response = await send(kind, '/v1/search/entities/more', { sourceId: source.id, text, group, cursor });
        cursor = response.statusCode === 200 ? cursorSchema.parse(response.json()).nextCursor : undefined;
      }
    }
  };

  const held = [];
  for (const asked of texts) held.push(await search(asked));
  // what the searches made while nothing was hidden answered is not the person's to hide
  answers.length = hidden.length === 0 ? answers.length : 0;
  state.hidden = hidden;
  for (const each of held) await follow('more results from before', each);
  for (const asked of texts) await follow('more results', await search(asked));
  await rig.app.close();
  return answers;
}

/** Searches that find one record by its ID and another by holding that ID as a value, which is when the relationship between the two is read and shown beside the second. */
export async function relatedReads(reader: Reader, role: Principal['role'], hidden: readonly string[]): Promise<readonly Answer[]> {
  const [source] = reader.mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const graph = mappingGraph(source, { linked: true });
  const person = reader.personOf(role);
  const policy = reader.hiding(() => hidden);
  const mapping = { ...reader.mapping, sources: [{ ...source, budgets: { ...source.budgets, requestsPerMinute: 100_000 } }] };
  const rig = await startSearchApp({ mapping, respond: graph.respond, context: graph.respond, policy, declaredTypesOf: reader.declaredTypesOf, appOptions: { seams: { ...communitySeams(), policy, principals: { resolve: () => Promise.resolve(person) } } } });
  const answers: Answer[] = [];
  const copied = valueLinksOf(source).map(({ other }) => graph.idOf(other));
  for (const entity of source.entities) {
    const body = { sourceId: source.id, text: graph.idOf(entity.type) };
    const response = await rig.app.inject({ method: 'POST', url: '/v1/search/entities', payload: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    answers.push({ request: { kind: 'related search', method: 'POST', url: '/v1/search/entities', body }, status: response.statusCode, body: response.body, copied });
  }
  await rig.app.close();
  return answers;
}
