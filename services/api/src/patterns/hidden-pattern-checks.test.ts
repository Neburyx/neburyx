import { describe, expect, it } from 'vitest';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';

const mapping = hiddenMapping();
const ME = LOCAL_IDENTITY.principal.id;
const VAULT: Hidden = { entityTypes: ['vault'] };

async function rig(hidden?: Hidden) {
  const started = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: restrictingPolicy(hidden === undefined ? {} : { [ME]: hidden }) });
  const post = async (url: string, payload: object) => {
    const response = await started.app.inject({ method: 'POST', url, payload });
    const body = response.json() as { error?: { traceId?: string } };
    if (body.error !== undefined) delete body.error.traceId;
    return { status: response.statusCode, text: JSON.stringify(body) };
  };
  return { ...started, post };
}

const definition = (anchorType: string, relationship: string, arrivesAt: string) => ({ anchorType, steps: [{ relationshipTypes: [relationship], direction: 'out', arrivesAt }] });
/** The same answer read with each side's own names taken out. */
const without = (text: string, entityType: string, relationship: string): string => text.replaceAll(entityType, '<type>').replaceAll(relationship, '<relationship>');

const CASES = [
  ['a step to a hidden type', definition('person', 'OPENS', 'vault'), definition('person', 'LOCKS', 'cellar')],
  ['a start at a hidden type', definition('vault', 'KNOWS', 'person'), definition('cellar', 'KNOWS', 'person')],
] as const;

describe.each(['/v1/patterns/validate', '/v1/patterns/preview'])('POST %s for a person with a hidden type', (url) => {
  it.each(CASES)('judges %s as one to a type the source does not declare', async (_name, hidden, undeclared) => {
    const { post } = await rig(VAULT);
    const [asked, unknown] = [await post(url, { sourceId: 'demo', definition: hidden }), await post(url, { sourceId: 'demo', definition: undeclared })];
    expect(without(asked.text, 'vault', 'OPENS')).toBe(without(unknown.text, 'cellar', 'LOCKS'));
    expect(asked.status).toBe(unknown.status);
    expect(asked.text).not.toMatch(/Vault|KEPT_IN/);
  });

  it('refuses a relationship row that ends at a hidden type, keeps the row that does not, and answers the whole source as before', async () => {
    const narrowed = await rig(VAULT);
    const whole = await rig();
    const throughDroppedRow = { sourceId: 'demo', definition: definition('person', 'OWNS', 'vault') };
    const visible = { sourceId: 'demo', definition: definition('person', 'OWNS', 'item') };
    expect((await narrowed.post(url, throughDroppedRow)).text).not.toBe((await whole.post(url, throughDroppedRow)).text);
    expect(await narrowed.post(url, visible)).toEqual(await whole.post(url, visible));
    expect((await narrowed.post(url, visible)).text).not.toContain('invalid');
    expect((await whole.post(url, throughDroppedRow)).text).not.toContain('invalid');
    expect(narrowed.executor.calls).toEqual([]);
  });
});

describe('POST /v1/graph/coverage for a person with a hidden type', () => {
  const asked = (entityType: string) => ({ sourceId: 'demo', entities: [{ ref: { sourceId: 'demo', entityType, stableId: 'x1' }, loadedRelationships: 0, loadedQuality: 'exact' }] });

  it('answers a hidden type as one the source does not declare, with the same events and no read', async () => {
    const { post, events, executor } = await rig(VAULT);
    const hidden = await post('/v1/graph/coverage', asked('vault'));
    const afterHidden = events.length;
    const undeclared = await post('/v1/graph/coverage', asked('cellar'));
    expect(hidden.status).toBe(404);
    expect(hidden).toEqual(undeclared);
    expect([afterHidden, events.length]).toEqual([1, 2]);
    expect(events.map((event) => ({ ...event, traceId: '' }))).toEqual([events[0], events[0]].map((event) => ({ ...event, traceId: '' })));
    expect(events[0]).toMatchObject({ action: 'entity.degree_preview', result: 'denied', sourceId: 'demo' });
    expect(executor.calls).toEqual([]);
  });

  it('answers a visible type, and every type when nothing is hidden', async () => {
    expect((await (await rig(VAULT)).post('/v1/graph/coverage', asked('person'))).status).toBe(200);
    expect((await (await rig()).post('/v1/graph/coverage', asked('vault'))).status).toBe(200);
  });
});
