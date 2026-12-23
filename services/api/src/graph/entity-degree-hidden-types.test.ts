import { sourceLinkSegmentOf } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';

/** `owned` is a number the customer keeps of what a person owns, hidden items included, and `ownedAt` when; the person type also lists both as ordinary properties, and `member`, which shares its label, lists the number too. */
const personWith = (more: Record<string, unknown>) => ({ type: 'person', label: 'Person', stable_id: 'id', degree: [{ type: 'OWNS', direction: 'out', property: 'owned', observed_at: 'ownedAt' }], ...more });

const mappingWith = (more: Record<string, unknown> = {}, source: Record<string, unknown> = {}) =>
  hiddenMapping({
    entities: [
      personWith({
        title: '{name} ({owned})',
        search: ['id', 'owned'],
        filterable: ['owned', 'ownedAt', 'state'],
        display: { key_properties: ['name', 'owned'], state_property: 'owned' },
        property_display: { owned: { label: 'Owned items' }, name: { label: 'Full name' } },
        ...more,
      }),
      { type: 'member', label: 'Person', stable_id: 'memberId', reference: ['owned'] },
      { type: 'item', label: 'Item', stable_id: 'id' },
      { type: 'vault', label: 'Vault', stable_id: 'id' },
    ],
    ...source,
  });

const record = (properties: Record<string, unknown>) => (call: ExecuteCall): Promise<ExecuteOutcome> =>
  Promise.resolve(call.templateId === 'entity-load' ? { status: 'rows', rows: [{ n: { $type: 'node', elementId: 'n1', labels: [call.cypher.includes('(n:`Item`)') ? 'Item' : 'Person'], properties: { id: 'p1', memberId: 'p1', name: 'Ada Pell', state: 'open', ...properties } } }] } : { status: 'rows', rows: [] });

async function read(hidden: Hidden, properties: Record<string, unknown>, options: { readonly more?: Record<string, unknown>; readonly entityType?: string; readonly mask?: boolean } = {}) {
  const app = await startSearchApp({ mapping: mappingWith(options.more), declaredTypesOf: DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), respond: record(properties) });
  const entityType = options.entityType ?? 'person';
  const lookup = (payload: Record<string, unknown>) => app.app.inject({ method: 'POST', url: '/v1/entities/lookup', payload: { sourceId: 'demo', ...payload } });
  // a keyed type is read by the value typed for it, its raw stable ID being no reference; a masked read takes the reference that lookup gave, since a typed value is refused with a mask
  const typed = await lookup({ value: { entityType, value: 'p1' } });
  const given = (typed.json() as { ref: { entityType: string; stableId: string } }).ref;
  const response = options.mask === true ? await lookup({ ref: { entityType: given.entityType, stableId: given.stableId }, mask: true }) : typed;
  await app.app.close();
  expect(response.statusCode, response.body).toBe(200);
  return { body: response.body, node: response.json() as { display: { title: string }; properties: { key: string }[]; qualityFlags: string[] } };
}

const counted = { owned: 4182, ownedAt: '2026-01-02' };
const keysOf = (node: { properties: { key: string }[] }) => node.properties.map((property) => property.key).sort();

describe('an entity read by a person a type is hidden from', () => {
  it.each(['person', 'member'])('holds no precomputed degree or its date when the record is read as %s', async (entityType) => {
    const { body, node } = await read({ entityTypes: ['vault'] }, counted, { entityType });
    expect(keysOf(node)).not.toContain('owned');
    expect(keysOf(node)).not.toContain('ownedAt');
    expect(body).not.toContain('4182');
    expect(body).not.toContain('2026-01-02');
  });

  it('is titled by its stable ID when the title used the degree, with no flag for it', async () => {
    const { node } = await read({ entityTypes: ['vault'] }, counted);
    expect(node.display.title).toBe('p1');
    expect(node.qualityFlags).toEqual([]);
    expect(keysOf(node)).toContain('name');
  });

  it.each([
    ['a plain type', {}, false],
    ['a keyed type', { pii: ['id'] }, false],
    ['a keyed type read masked', { pii: ['id'] }, true],
  ])('titles %s as a type with no title rule', async (_name, more, mask) => {
    const hidden = { entityTypes: ['vault'] };
    const [used, ruleless] = [await read(hidden, counted, { more, mask }), await read(hidden, counted, { more: { ...more, title: undefined }, mask })];
    expect(used.node.display.title).toBe(ruleless.node.display.title);
    expect(used.node.qualityFlags).toEqual(ruleless.node.qualityFlags);
    expect(used.node.display.title === 'p1').toBe(!mask);
  });

  it('answers the same whether the record holds a number, a text or nothing there', async () => {
    const hidden = { entityTypes: ['vault'] };
    const [number, text, none] = [await read(hidden, counted), await read(hidden, { owned: 'many', ownedAt: 7 }), await read(hidden, {})];
    expect(text.node).toEqual(number.node);
    expect(none.node).toEqual(number.node);
  });

  it('is as before for a person nothing is hidden from, masked or not', async () => {
    const [plain, masked] = [await read({}, counted), await read({}, counted, { mask: true })];
    expect(plain.node.display.title).toBe('Ada Pell (4182)');
    expect(masked.node.display.title).toBe('Ada Pell (4182)');
    expect(keysOf(plain.node)).toEqual(expect.arrayContaining(['name', 'owned', 'ownedAt', 'state']));
  });

  it('holds none of them for a person only a relationship type is hidden from', async () => {
    const { body, node } = await read({ relationshipTypes: ['OWNS'] }, counted);
    expect(keysOf(node)).not.toContain('owned');
    expect(body).not.toContain('4182');
  });
});

describe('a degree declared only on a type that is hidden', () => {
  /** `vault` alone declares the degree; `person` and `item`, whose label is another, hold properties of the same two names, which a node of both labels would carry. */
  const declaredOnVault = hiddenMapping({
    entities: [
      { type: 'person', label: 'Person', stable_id: 'id', filterable: ['openers', 'openersAt'] },
      { type: 'member', label: 'Person', stable_id: 'memberId' },
      { type: 'item', label: 'Item', stable_id: 'id', filterable: ['openers', 'openersAt'] },
      { type: 'vault', label: 'Vault', stable_id: 'id', degree: [{ type: 'OPENS', direction: 'in', property: 'openers', observed_at: 'openersAt' }] },
    ],
  });

  it.each(['person', 'member', 'item'])('is given to nobody the type is hidden from, on %s', async (entityType) => {
    const app = await startSearchApp({ mapping: declaredOnVault, declaredTypesOf: DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['vault'] } }), respond: record({ openers: 4182, openersAt: '2026-01-02' }) });
    const response = await app.app.inject({ method: 'GET', url: `/v1/entities/demo/${entityType}/p1` });
    await app.app.close();
    expect(response.statusCode, response.body).toBe(200);
    expect(keysOf(response.json())).not.toContain('openers');
    expect(keysOf(response.json())).not.toContain('openersAt');
    expect(response.body).not.toContain('4182');
    expect(response.body).not.toContain('2026-01-02');
  });
});

describe('the source link of an entity that holds a precomputed degree, for a person a type is hidden from', () => {
  const redirect = async (more: Record<string, unknown>) => {
    const app = await startSearchApp({ mapping: mappingWith({ link: 'https://records.invalid/person/{id}', ...more }), declaredTypesOf: DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['vault'] } }), respond: record(counted) });
    const response = await app.app.inject({ method: 'GET', url: `/v1/source-links/${encodeURIComponent(sourceLinkSegmentOf({ form: 'entity', ref: { sourceId: 'demo', entityType: 'person', stableId: 'p1' } }))}` });
    await app.app.close();
    return [response.statusCode, response.headers['location'], response.body];
  };

  it('redirects as for a type with no degree declaration', async () => {
    expect(await redirect({})).toEqual(await redirect({ degree: undefined }));
    expect((await redirect({})).slice(0, 2)).toEqual([302, 'https://records.invalid/person/p1']);
  });
});

describe('a flag taken from a precomputed degree property', () => {
  const flagged = {
    derived: [{ id: 'through-item', from: 'person', to: 'person', via: ['OWNS', 'item', 'OWNS'], rule_version: 1, stop_list_property: 'owned' }],
    relationships: [{ type: 'OWNS', from: 'person', to: 'item' }],
    patterns: [],
    style_rules: [{ id: 'marked', label: 'Marked', applies_to: 'person', when: { property: 'owned', op: 'eq', value: true }, effect: { badge: 'amber' } }],
    demo_case: undefined,
  };
  const markedAs = async (hidden: Hidden, entityType: 'person' | 'item') => {
    const app = await startSearchApp({ mapping: mappingWith({ filterable: ['owned', 'state'], title: undefined }, flagged), declaredTypesOf: () => ({ entityTypes: new Set(['person', 'member', 'item', 'vault']), relationshipTypes: new Set(['OWNS']) }), policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), respond: record({ owned: true }) });
    const response = await app.app.inject({ method: 'GET', url: `/v1/entities/demo/${entityType}/p1` });
    await app.app.close();
    expect(response.statusCode, response.body).toBe(200);
    const node = response.json() as { display: { styleRules?: string[] }; qualityFlags: string[] };
    return [node.display.styleRules ?? [], node.qualityFlags];
  };

  it('is not set for a person a type is hidden from, by a stop list or by a style rule', async () => {
    const hidden = { entityTypes: ['vault'] };
    expect([await markedAs(hidden, 'person'), await markedAs(hidden, 'item')]).toEqual([[[], []], [[], []]]);
    expect([await markedAs({}, 'person'), await markedAs({}, 'item')]).toEqual([[['marked'], []], [[], ['stop-listed']]]);
  });
});
