import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, Principal, Seams } from '../seams/seams.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { plainNode, entityRows } from '../testing/entity-fixtures.js';
import { grantedOn, revealingPolicy } from '../testing/masking-policy.js';
import { LOCAL_PRINCIPAL, TestExecutor } from '../testing/gate.js';
import { DECLARED, hiddenMapping, restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { postSearch, searchMappingOf, startSearchApp } from '../testing/search-app.js';
import { withOnlineIndexes } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import type { MappingModel } from '../mapping/model.js';
import { isNormalizedItem } from '../gate/normalize/index.js';
import type { PlannedFrom } from '../gate/types.js';
import { RELATED_CONTEXT_ID } from '../gate/templates/related-context.js';
import { SEARCH_EXACT_ID } from '../gate/templates/search-exact.js';

// A check of the policy that another layer repeats is tested here on one layer alone.

const widgetRow = (id: string) => plainNode(['Widget'], { widgetId: id, ownerName: 'Ivo Lowe' }, `4:s:${id}`);

function rig(mapping: MappingModel, policy: Seams['policy'], declaredTypesOf?: typeof DECLARED) {
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const executor = new TestExecutor(withOnlineIndexes(source, () => Promise.resolve(entityRows(widgetRow('W-1'), widgetRow('W-2')))));
  const events: AuditEvent[] = [];
  const record = (event: AuditEvent) => Promise.resolve(void events.push(event));
  const { gate } = testSourceGate(mapping, { seams: { ...communitySeams(), policy, audit: { record }, readAudit: { record } }, executor, ...(declaredTypesOf === undefined ? {} : { declaredTypesOf }) });
  const search = (principal: Principal, entityType: string, property: string, more: { readonly limit?: number; readonly cursor?: string; readonly mask?: boolean; readonly plannedFrom?: PlannedFrom } = {}) =>
    gate.run({ traceId: 'tr-test', principal, sourceId: source.id, templateId: SEARCH_EXACT_ID, params: { text: 'W-1', targets: [{ entityType, property, match: 'value' }] }, limit: 25, ...more });
  const context = (principal: Principal, hits: readonly object[], exact: readonly object[]) =>
    gate.run({ traceId: 'tr-test', principal, sourceId: source.id, templateId: RELATED_CONTEXT_ID, params: { hits, exact }, limit: 25 });
  const reads = () => executor.calls.filter((call) => call.templateId !== 'schema-indexes').length;
  return { search, context, reads, events };
}

const signedIn = (grantsVersion: number): Principal => ({ ...LOCAL_PRINCIPAL, role: 'viewer', grantsVersion, grants: [{ sourceId: 'demo', viewSensitive: false }] });

const codeOf = (promise: Promise<unknown>): Promise<string> => promise.then(
  () => 'ok',
  (error: unknown) => (error instanceof AppError ? error.code : 'not an AppError'),
);

describe('a search at the gate', () => {
  it('refuses a target of a type hidden from the person and reads no data', async () => {
    const { search, reads } = rig(hiddenMapping(), restrictingPolicy({ [LOCAL_PRINCIPAL.id]: { entityTypes: ['vault'] } }), DECLARED);
    const code = await codeOf(search(LOCAL_PRINCIPAL, 'vault', 'id'));
    expect(reads()).toBe(0);
    expect(code).toBe('INVALID_REQUEST');
  });

  it('refuses a read planned under masking that no longer holds, and reads no data', async () => {
    const { search, reads } = rig(searchMappingOf(), communitySeams().policy);
    expect(await codeOf(search(LOCAL_PRINCIPAL, 'widget', 'widgetId', { plannedFrom: { mask: true } }))).toBe('CONFLICT');
    expect(reads()).toBe(0);
  });

  it('masks the rows for a person who may reveal and has no reveal on record', async () => {
    const { search } = rig(searchMappingOf(), revealingPolicy());
    const [item] = (await search({ ...LOCAL_PRINCIPAL, ...grantedOn(true) }, 'widget', 'widgetId', { mask: false })).items;
    if (item === undefined || !isNormalizedItem(item)) throw new Error('the read returned no result');
    expect(item.nodes[0]?.properties.find((property) => property.key === 'ownerName')).toMatchObject({ masked: true });
  });

  it('records as denied a context read that names a record of a hidden type, and reads no data', async () => {
    const { context, reads, events } = rig(hiddenMapping(), restrictingPolicy({ [LOCAL_PRINCIPAL.id]: { entityTypes: ['vault'] } }), DECLARED);
    const at = (entityType: string) => ({ sourceId: 'demo', entityType, stableId: 'p1' });
    expect(await codeOf(context(LOCAL_PRINCIPAL, [at('person')], [at('vault')]))).toBe('NOT_FOUND');
    expect(reads()).toBe(0);
    expect(events.map((event) => event.result)).toEqual(['denied']);
  });

  it('refuses the cursor of a page made for another person of the same role and grants, and reads no data', async () => {
    const { search, reads } = rig(searchMappingOf(), createRolePolicy());
    const { nextCursor } = await search(signedIn(1), 'widget', 'widgetId', { limit: 1 });
    if (nextCursor === undefined) throw new Error('the first page has no cursor');
    const before = reads();
    expect(await codeOf(search({ ...signedIn(1), id: 'another-person' }, 'widget', 'widgetId', { limit: 1, cursor: nextCursor }))).toBe('CURSOR_INVALIDATED');
    expect(reads()).toBe(before);
  });

  it('refuses the cursor of a page read unmasked when the next page asks for the mask, and reads no data', async () => {
    const { search, reads } = rig(searchMappingOf(), communitySeams().policy);
    const { nextCursor } = await search(LOCAL_PRINCIPAL, 'widget', 'widgetId', { limit: 1 });
    if (nextCursor === undefined) throw new Error('the first page has no cursor');
    const before = reads();
    expect(await codeOf(search(LOCAL_PRINCIPAL, 'widget', 'widgetId', { limit: 1, cursor: nextCursor, mask: true }))).toBe('CURSOR_INVALIDATED');
    expect(reads()).toBe(before);
  });

  it('masks the rows for a person the policy masks, though the request asks for no mask', async () => {
    const { search } = rig(searchMappingOf(), createRolePolicy());
    const [item] = (await search(signedIn(1), 'widget', 'widgetId', { mask: false })).items;
    if (item === undefined || !isNormalizedItem(item)) throw new Error('the read returned no result');
    expect(item.nodes[0]?.properties.find((property) => property.key === 'ownerName')).toMatchObject({ masked: true, maskedBy: 'policy' });
    expect(JSON.stringify(item)).not.toContain('Ivo Lowe');
  });

  it('refuses the cursor of a page made under another version of the policy for the person, and reads no data', async () => {
    const { search, reads } = rig(searchMappingOf(), createRolePolicy());
    const { nextCursor } = await search(signedIn(1), 'widget', 'widgetId', { limit: 1 });
    if (nextCursor === undefined) throw new Error('the first page has no cursor');
    expect(await codeOf(search(signedIn(1), 'widget', 'widgetId', { limit: 1, cursor: nextCursor }))).toBe('ok');
    const before = reads();
    expect(await codeOf(search(signedIn(2), 'widget', 'widgetId', { limit: 1, cursor: nextCursor }))).toBe('CURSOR_INVALIDATED');
    expect(reads()).toBe(before);
  });
});

describe('a search by a person a type is hidden from, where another type has its label', () => {
  it('answers a filter on the other type as one on a type the source does not declare, and reads nothing', async () => {
    const entity = (type: string, label: string) => ({ type, label, stable_id: `${type}Id`, search: [`${type}Id`] });
    const mapping = searchMappingOf({ entities: [entity('widget', 'Widget'), entity('vault', 'Vault'), entity('locker', 'Vault')] });
    const declaredTypesOf = () => ({ entityTypes: new Set(['widget', 'vault', 'locker']), relationshipTypes: new Set<string>() });
    const policy = restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['vault'] } });
    const { app, executor } = await startSearchApp({ mapping, declaredTypesOf, policy });
    const answer = await postSearch(app, { sourceId: 'demo', text: 'needle', entityTypes: ['locker'] });
    expect([answer.statusCode, answer.json<{ error?: { code: string } }>().error?.code]).toEqual([400, 'INVALID_REQUEST']);
    expect(executor.calls).toEqual([]);
    await app.close();
  });
});

describe('a search by a person with no role', () => {
  it('is refused at the route, with no read', async () => {
    const events: AuditEvent[] = [];
    const audit = { record: (event: AuditEvent) => Promise.resolve(void events.push(event)) };
    const principals = { resolve: () => Promise.resolve<Principal>({ ...LOCAL_PRINCIPAL, role: null }) };
    const { app, executor } = await startSearchApp({ appOptions: { seams: { ...communitySeams(), policy: createRolePolicy(), principals, audit } } });
    const answer = await postSearch(app, { sourceId: 'demo', text: 'W-001' });
    expect([answer.statusCode, answer.json<{ error?: { code: string } }>().error?.code, executor.calls.length]).toEqual([403, 'ACCESS_DENIED', 0]);
    expect(events).toEqual([expect.objectContaining({ action: 'access.denied', result: 'denied' })]);
    await app.close();
  });
});
