import { rmSync } from 'node:fs';
import { errorResponseSchema, type ProfileExtension } from '@neburyx/contracts';
import { createCaptureRoute } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testSigner } from '@neburyx/ee-evidence/testing';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it } from 'vitest';
import type { Principal } from '../seams/seams.js';
import { el, exportWebRoot, startExportRig } from '../testing/export-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const view = { entities: [el('widget', 'W-1'), el('widget', 'W-2')] };

/** A capture where the policy version reads as another one for exactly the decision numbered `flipAt`, then as its first value again. */
async function captureWithFlip(flipAt: number) {
  const store = createStubEvidencePackStore();
  let calls = 0;
  const successes: string[] = [];
  const extension: ProfileExtension = {
    name: 'evidence',
    routeGroups: [{ routes: [createCaptureRoute({ current: () => ({ ready: true as const, store, signer: testSigner }), audit: () => ({ record: async (event) => void successes.push(event.action) }) })] }],
  };
  const rig = await startExportRig({ extension, grantsVersion: () => (calls++ === flipAt ? 9 : 7) });
  const investigation = await rig.open();
  calls = 0;
  const post = (key: string) =>
    rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { 'content-type': 'application/json', 'idempotency-key': key }, payload: JSON.stringify(view) });
  const response = await post('capture-bind-00000001-abc');
  const kept = await store.list({ investigationId: investigation.id, limit: 10 });
  const eventsAfterFirst = [...successes];
  // the binding is stable again: the same key replays the refusal, a new key makes the pack
  const sameKey = response.statusCode === 409 ? await post('capture-bind-00000001-abc') : undefined;
  const newKey = response.statusCode === 409 ? await post('capture-bind-00000002-abc') : undefined;
  const afterRetries = await store.list({ investigationId: investigation.id, limit: 10 });
  await rig.stop();
  return { response, kept, eventsAfterFirst, successes, sameKey, newKey, afterRetries };
}

describe('a capture whose policy version changes while the view is read, also when it changes back', () => {
  it('answers the published pack-binding-changed refusal and keeps no pack, file or capture event', async () => {
    let refused = 0;
    for (let flipAt = 0; flipAt < 10; flipAt += 1) {
      const { response, kept, eventsAfterFirst, successes, sameKey, newKey, afterRetries } = await captureWithFlip(flipAt);
      if (response.statusCode === 201) {
        expect(kept.packs).toHaveLength(1);
        continue;
      }
      refused += 1;
      expect(response.statusCode, `call ${flipAt}`).toBe(409);
      expect(response.json()).toEqual({ error: { code: 'CONFLICT', message: 'The source or its policy changed while this pack was being made, so no pack was kept. Make the pack again.', retryable: false, traceId: expect.any(String), details: { reason: 'pack-binding-changed' } } });
      expect(errorResponseSchema.safeParse(response.json()).success).toBe(true);
      expect(kept.packs).toEqual([]);
      expect(eventsAfterFirst).toEqual([]);
      expect(sameKey?.statusCode).toBe(409);
      expect(sameKey?.headers['idempotent-replay']).toBe('true');
      expect(sameKey?.json()).toMatchObject({ error: { code: 'CONFLICT', details: { reason: 'pack-binding-changed' } } });
      expect(newKey?.statusCode).toBe(201);
      expect(afterRetries.packs).toHaveLength(1);
      expect(successes).toEqual(['evidence.pack.create']);
    }
    // the first decision of a capture is the one the idempotency key is kept under, which a flip there does not refuse
    expect(refused).toBeGreaterThanOrEqual(3);
  });
});

describe('a capture by a person whose access changed while the view was read', () => {
  const started: Principal = { ...LOCAL_PRINCIPAL, role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };

  const roleChanged = ['their role', { ...started, role: 'viewer' } as const, 409, { code: 'CONFLICT', details: { reason: 'pack-binding-changed' } }] as const;
  const disabled = ['their being disabled', undefined, 401, { code: 'UNAUTHENTICATED' }] as const;
  // as the source answers the change comes before the pack is made; as the store takes it, while the write of the pack and its record is under way
  it.each([
    ['the source answers', ...roleChanged],
    ['the source answers', ...disabled],
    ['the store takes the pack', ...roleChanged],
    ['the store takes the pack', ...disabled],
  ])('answers as a new request would be and keeps no pack or capture event, for a change as %s: %s', async (when, _change, changed, status, error) => {
    const kept = createStubEvidencePackStore();
    const writing: { onAppend: () => void } = { onAppend: () => undefined };
    const store: typeof kept = {
      ...kept,
      append: (input, chunks, inTransaction) => {
        writing.onAppend();
        return kept.append(input, chunks, inTransaction);
      },
    };
    const successes: string[] = [];
    const person: { now: Principal | undefined } = { now: started };
    const extension: ProfileExtension = {
      name: 'evidence',
      routeGroups: [{ routes: [createCaptureRoute({ current: () => ({ ready: true as const, store, signer: testSigner }), audit: () => ({ record: async (event) => void successes.push(event.action) }) })] }],
    };
    let armed = false;
    const rig = await startExportRig({
      extension,
      policy: createRolePolicy(),
      principals: { resolve: () => Promise.resolve(started), current: () => Promise.resolve(person.now), again: () => Promise.resolve(person.now) },
      // the person changes as the source answers, so after the request began and before anything is kept
      answer: () => {
        if (armed && when === 'the source answers') person.now = changed;
        return undefined;
      },
    });
    const investigation = await rig.open();
    armed = true;
    if (when === 'the store takes the pack') writing.onAppend = () => void (person.now = changed);
    const response = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { 'content-type': 'application/json', 'idempotency-key': 'capture-person-000001-abc' }, payload: JSON.stringify(view) });
    expect(response.statusCode, response.body).toBe(status);
    expect(response.json()).toMatchObject({ error });
    expect((await store.list({ investigationId: investigation.id, limit: 10 })).packs).toEqual([]);
    expect(successes).toEqual([]);
    // the refusal is not kept under the key, so the same request makes the pack once nothing changes
    armed = false;
    writing.onAppend = () => undefined;
    person.now = started;
    const retried = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { 'content-type': 'application/json', 'idempotency-key': 'capture-person-000001-abc' }, payload: JSON.stringify(view) });
    expect(retried.statusCode, retried.body).toBe(201);
    expect(retried.headers['idempotent-replay']).toBeUndefined();
    await rig.stop();
  });
});
