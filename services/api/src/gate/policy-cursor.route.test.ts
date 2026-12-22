import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import type { Principal } from '../seams/seams.js';
import { FUZZ_SOURCE, startFuzzRig } from '../testing/fuzz-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';

const signedIn = (role: 'investigator' | 'viewer', grantsVersion: number, grants = [{ sourceId: FUZZ_SOURCE, viewSensitive: false }]): Principal => ({ ...LOCAL_PRINCIPAL, role, grantsVersion, grants });
let person = signedIn('investigator', 1);
const rig = await startFuzzRig({ seams: { policy: createRolePolicy(), principals: { resolve: () => Promise.resolve(person) } } });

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
