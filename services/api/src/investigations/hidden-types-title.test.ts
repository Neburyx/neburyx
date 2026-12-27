import { investigationResponseSchema, openInvestigationResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { MappingModel } from '../mapping/model.js';
import { makeToken } from '../reference/token.js';
import { memoryAppStore } from '../testing/app-store.js';
import { mappingOf } from '../testing/gate-fixtures.js';
import { TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { baseSource } from '../testing/mapping.js';
import { graphOf, started, VOCABULARIES, type Words } from '../testing/reopen-rig.js';

/** A number of all a node's relationships, the hidden ones with the others, told apart from anything else in an answer. */
const DEGREE = 9731;

/** The plain type is keyed, and its display title holds the precomputed degree. */
const titledByDegree = (words: Words, title = '{id} ({linksOut})'): MappingModel =>
  mappingOf(
    baseSource({
      id: 'demo',
      synthetic: true,
      entities: [
        { type: words.plain, label: words.Plain, stable_id: 'id', search: ['id'], pii: [{ property: 'id', class: 'name' }], degree: [{ type: words.knows, direction: 'out', property: 'linksOut' }], title },
        { type: words.item, label: words.Item, stable_id: 'id', search: ['id'] },
        { type: words.hidden, label: words.Hidden, stable_id: 'id', search: ['id'] },
      ],
      relationships: [
        { type: words.knows, from: words.plain, to: words.plain, stable_id: 'linkId' },
        { type: words.owns, from: words.plain, to: words.hidden },
      ],
    }),
  );

describe.each(VOCABULARIES)('a generated title that holds a number of relationships, for a person who may not see $hidden', (words) => {
  const entity = { sourceId: 'demo', entityType: words.plain, stableId: makeToken(TEST_REFERENCE_KEYS, { sourceId: 'demo', entityType: words.plain }, 'P-1') };
  const options = { mapping: titledByDegree(words), graph: graphOf(words), properties: { 'P-1': { linksOut: DEGREE } } };

  async function openedWhole() {
    const store = memoryAppStore();
    const whole = await started(words, {}, store, options);
    const open = () => whole.app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', caseRef: 'CASE-1', entity } });
    const created = openInvestigationResponseSchema.parse((await open()).json());
    expect(created.investigation.title).toContain(String(DEGREE));
    await whole.app.close();
    return { store, id: created.investigation.id };
  }

  it('is not answered when the investigation is read', async () => {
    const { store, id } = await openedWhole();
    const restricted = await started(words, { entityTypes: [words.hidden] }, store, options);
    const answer = await restricted.read(id);
    expect(answer.statusCode).toBe(200);
    expect(answer.body).not.toContain(String(DEGREE));
    expect(investigationResponseSchema.parse(answer.json()).investigation.title).toBe(words.Plain);
    await restricted.app.close();
  });

  it('is made again without it when the investigation is opened from the entity', async () => {
    const { store, id } = await openedWhole();
    const restricted = await started(words, { entityTypes: [words.hidden] }, store, options);
    const answer = await restricted.app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', caseRef: 'CASE-1', entity } });
    expect(answer.statusCode).toBe(200);
    expect(answer.body).not.toContain(String(DEGREE));
    const reopened = openInvestigationResponseSchema.parse(answer.json());
    expect(reopened.investigation.id).toBe(id);
    expect(reopened.investigation.title.startsWith(`${words.Plain} `)).toBe(true);
    await restricted.app.close();
  });

  it('is not answered once the mapping no longer puts the number in a title', async () => {
    const { store, id } = await openedWhole();
    const restricted = await started(words, { entityTypes: [words.hidden] }, store, { ...options, mapping: titledByDegree(words, '{id}') });
    const answer = await restricted.read(id);
    expect(answer.statusCode).toBe(200);
    expect(answer.body).not.toContain(String(DEGREE));
    await restricted.app.close();
  });

  it('is not answered when an open that makes an investigation finds one made meanwhile', async () => {
    const { store, id } = await openedWhole();
    const missed = { ...store, findReusableInvestigation: () => Promise.resolve(undefined) };
    const restricted = await started(words, { entityTypes: [words.hidden] }, missed, options);
    const answer = await restricted.app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', caseRef: 'CASE-1', entity } });
    expect(answer.statusCode).toBe(200);
    expect(openInvestigationResponseSchema.parse(answer.json()).investigation.id).toBe(id);
    expect(answer.body).not.toContain(String(DEGREE));
    await restricted.app.close();
  });

  it('stays as it was for a person with no restriction', async () => {
    const { store, id } = await openedWhole();
    const whole = await started(words, {}, store, options);
    expect(investigationResponseSchema.parse((await whole.read(id)).json()).investigation.title).toContain(String(DEGREE));
    await whole.app.close();
  });
});
