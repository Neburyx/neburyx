import { rmSync } from 'node:fs';
import { errorResponseSchema, type ProfileExtension } from '@neburyx/contracts';
import { createCaptureRoute } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testSigner } from '@neburyx/ee-evidence/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { el, exportWebRoot, startExportRig } from '../testing/export-rig.js';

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
