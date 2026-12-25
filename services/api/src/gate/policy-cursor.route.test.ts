import { afterEach, describe, expect, it } from 'vitest';
import type { Principal } from '../seams/seams.js';
import { changingRule } from '../testing/changing-rule.js';
import { FUZZ_ENTITIES, FUZZ_MAPPING, FUZZ_SOURCE, fuzzMappingOf, startFuzzRig } from '../testing/fuzz-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';

const signedIn = (role: 'investigator' | 'viewer', grantsVersion: number, grants = [{ sourceId: FUZZ_SOURCE, viewSensitive: false }]): Principal => ({ ...LOCAL_PRINCIPAL, role, grantsVersion, grants });
let person = signedIn('investigator', 1);
const rule = changingRule(FUZZ_MAPPING);
const rig = await startFuzzRig({ declaredTypesOf: rule.declaredTypesOf, seams: { policy: rule.policy, principals: { resolve: () => Promise.resolve(person) } } });

const expand = (cursor?: string) => rig.post('/v1/graph/expand', { sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: 'W-1' }, neighborTypes: ['gadget'], limit: 2, ...(cursor === undefined ? {} : { cursors: { gadget: cursor } }) });

async function firstCursor(): Promise<string> {
  person = signedIn('investigator', 1);
  const response = await expand();
  const cursor = (response.json() as { pages: { nextCursor?: string }[] }).pages[0]?.nextCursor;
  if (cursor === undefined) throw new Error(`no next page: ${response.body}`);
  rig.executor.calls.length = 0;
  return cursor;
}

describe('the cursor of an expansion under a role policy', () => {
  it('pages on while the decision is the same', async () => {
    const cursor = await firstCursor();
    expect((await expand(cursor)).statusCode).toBe(200);
  });

  it.each([
    ['the role changes', () => signedIn('viewer', 1)],
    ['the grants of the person change', () => signedIn('investigator', 2)],
    ['the sensitive-properties grant of the source changes', () => signedIn('investigator', 1, [{ sourceId: FUZZ_SOURCE, viewSensitive: true }])],
  ])('is CURSOR_INVALIDATED and runs no statement when %s', async (_name, changed) => {
    const cursor = await firstCursor();
    person = changed();
    const response = await expand(cursor);
    expect(response.json()).toMatchObject({ error: { code: 'CURSOR_INVALIDATED' } });
    expect(rig.executor.calls).toEqual([]);
  });

  it('is answered as a source the person may not read, and runs no statement, once the grant is removed', async () => {
    const cursor = await firstCursor();
    person = signedIn('investigator', 2, []);
    const refused = await expand(cursor);
    const unknown = await rig.post('/v1/graph/expand', { sourceId: 'no-such-source', ref: { entityType: 'widget', stableId: 'W-1' }, neighborTypes: ['gadget'], limit: 2 });
    expect([refused.statusCode, refused.json()]).toMatchObject([unknown.statusCode, { error: { code: (unknown.json() as { error: { code: string } }).error.code } }]);
    expect(rig.executor.calls).toEqual([]);
  });
});

describe('the cursor of an expansion and the rule that applied to it', () => {
  const hiding = (type: string) => ({ entityTypes: [], relationshipTypes: [type] });
  const [first, second] = [...new Set(FUZZ_MAPPING.sources[0]?.relationships.map((relationship) => relationship.type))].filter((type) => type !== FUZZ_MAPPING.sources[0]?.relationships[0]?.type);

  afterEach(() => rule.change());

  it.each([
    ['a rule is added', undefined, first],
    ['the rule hides something else', first, second],
    ['the rule is taken back', first, undefined],
  ])('is CURSOR_INVALIDATED and runs no statement once %s, and pages on when the rule is as it was', async (_name, before, after) => {
    if (before !== undefined) rule.change(hiding(before));
    const cursor = await firstCursor();
    rule.change(after === undefined ? undefined : hiding(after));
    expect((await expand(cursor)).json()).toMatchObject({ error: { code: 'CURSOR_INVALIDATED' } });
    expect(rig.executor.calls).toEqual([]);
    rule.change(before === undefined ? undefined : hiding(before));
    expect((await expand(cursor)).statusCode).toBe(200);
  });
});

describe('the cursor of an expansion and the personal marks it was made under', () => {
  const remarked = (type: string, over: Readonly<Record<string, unknown>>) => fuzzMappingOf(FUZZ_ENTITIES.map((entity) => (entity.type === type ? { ...entity, ...over } : entity)));

  afterEach(() => rule.remark(FUZZ_MAPPING));

  it.each([
    ['a property is newly marked', remarked('gadget', { pii: [{ property: 'region', class: 'text' }] })],
    ['a mark is removed', remarked('widget', { pii: [] })],
    ["a mark's class changes", remarked('widget', { pii: [{ property: 'ownerName', class: 'text' }] })],
    ["a marked type's label changes", remarked('holder', { label: 'Keeper' })],
  ])('is CURSOR_INVALIDATED and runs no statement once %s, and pages on when the marks are as they were', async (_name, after) => {
    const cursor = await firstCursor();
    rule.remark(after);
    expect((await expand(cursor)).json()).toMatchObject({ error: { code: 'CURSOR_INVALIDATED' } });
    expect(rig.executor.calls).toEqual([]);
    rule.remark(FUZZ_MAPPING);
    expect((await expand(cursor)).statusCode).toBe(200);
  });
});
