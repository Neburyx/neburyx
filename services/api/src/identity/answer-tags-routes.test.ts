import { rmSync } from 'node:fs';
import { communityDecision, createExportResponseSchema, evidencePackCreatedSchema, evidencePackListSchema, evidencePackSummarySchema, investigationListResponseSchema, meResponseSchema, ownedViewListResponseSchema, type AnswerTags, type PolicyProvider, type ProfileExtension } from '@neburyx/contracts';
import { createCaptureRoute, createListRoutes, createPackReadRoute } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testSigner } from '@neburyx/ee-evidence/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { el, exportWebRoot, startExportRig, type ExportRigOptions } from '../testing/export-rig.js';
import { versionedPolicy } from '../testing/versioned-policy.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const json = { 'content-type': 'application/json' };
const view = { entities: [el('widget', 'W-1')] };

function evidence(): ProfileExtension {
  const store = createStubEvidencePackStore();
  const current = () => ({ ready: true as const, store, signer: testSigner });
  const audit = { record: async () => undefined };
  const routes = [createCaptureRoute({ current, audit: () => audit }), ...createListRoutes({ current, retentionDays: () => undefined }), createPackReadRoute({ current, durable: () => audit, logger: () => undefined })];
  return { name: 'evidence', routeGroups: [{ routes }] };
}

const tagsIn = (said: object): AnswerTags => Object.fromEntries(Object.entries(said).filter(([field]) => ['allowanceTag', 'sourceTag', 'reusable'].includes(field)));
const firstOf = (items: readonly object[]): AnswerTags => {
  expect(items.length).toBeGreaterThan(0);
  return tagsIn(items[0] ?? {});
};

async function started(options: ExportRigOptions) {
  const rig = await startExportRig({ extension: evidence(), ...options });
  const investigation = await rig.open();
  const me = async (): Promise<AnswerTags> => tagsIn(meResponseSchema.parse((await rig.app.inject({ url: '/v1/me' })).json()).sources[0] ?? {});
  const answered = async (made: Promise<{ readonly statusCode: number; readonly headers: Record<string, unknown>; json(): unknown }>) => {
    const response = await made;
    expect(response.statusCode, JSON.stringify(response.json())).toBeLessThan(300);
    return { body: response.json(), replayed: response.headers['idempotent-replay'] === 'true' };
  };
  const get = async (url: string): Promise<unknown> => (await answered(rig.app.inject({ url }))).body;
  const packs = async (url: string): Promise<AnswerTags> => firstOf(evidencePackListSchema.parse(await get(url)).items);
  const capture = async () => {
    const { body, replayed } = await answered(rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { ...json, 'idempotency-key': 'tags-capture-key-000001' }, payload: JSON.stringify(view) }));
    return { made: evidencePackCreatedSchema.parse(body), replayed };
  };
  const exported = async () => {
    const { body, replayed } = await answered(rig.create(investigation.id, { kind: 'view', format: 'json', ...view }, 'tags-export-key-000001'));
    return { made: createExportResponseSchema.parse(body), replayed };
  };
  const saved = async () => answered(rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/views`, headers: { ...json, 'if-match': '"1"' }, payload: JSON.stringify({ name: 'Saved', notes: '' }) }));
  const answers = async (): Promise<Record<string, AnswerTags>> => {
    const { made } = await capture();
    await saved();
    return {
      'the list of recent investigations': firstOf(investigationListResponseSchema.parse(await get('/v1/investigations')).items),
      'the list of saved views': firstOf(ownedViewListResponseSchema.parse(await get('/v1/views')).items.map((item) => item.investigation)),
      'a prepared export': tagsIn((await exported()).made),
      'a captured evidence pack': tagsIn(made),
      'the list of evidence packs': await packs('/v1/evidence-packs'),
      'the list of an investigation’s packs': await packs(`/v1/investigations/${investigation.id}/evidence-packs`),
      'an open evidence pack': tagsIn(evidencePackSummarySchema.parse(await get(`/v1/evidence-packs/${made.packId}`))),
    };
  };
  return { rig, me, answers, capture, exported };
}

/** A signed-in person from whom the test hides types. */
function hidingPolicy(hidden: () => readonly string[]): PolicyProvider {
  const decided = () => ({ ...communityDecision(), sensitiveGrant: false, policyVersion: 'investigator.g1', restrictedEntityTypes: [...hidden()] });
  return { ...versionedPolicy(() => 1), decidePerson: () => Promise.resolve({ ...decided(), restrictedEntityTypes: [] }), decideSource: () => Promise.resolve({ ...decided(), policyVersion: 'investigator.g1.s0.m0' }) };
}

describe('what the application’s own answers say of their source to a signed-in person', () => {
  let signedIn: Awaited<ReturnType<typeof started>>;
  beforeAll(async () => {
    signedIn = await started({ policy: versionedPolicy(() => 1) });
  });
  afterAll(async () => {
    await signedIn.rig.stop();
  });

  it('is what /v1/me says of the source, on each answer the page keeps', async () => {
    const me = await signedIn.me();
    expect(Object.keys(me).toSorted()).toEqual(['allowanceTag', 'reusable', 'sourceTag']);
    for (const [answer, tags] of Object.entries(await signedIn.answers())) expect({ answer, tags }).toEqual({ answer, tags: me });
  });
});

describe('a replay after something of the source was hidden', () => {
  it('says what its first answer was made under, which /v1/me no longer says, and that it cannot be kept now', async () => {
    // a type is hidden from the start and every rule has one name, so that hiding another leaves the policy version as it was
    let hidden: readonly string[] = ['sprocket'];
    const declaredTypesOf = () => ({ entityTypes: new Set(['widget', 'gadget', 'sprocket']), relationshipTypes: new Set(['MADE_FROM']), ruleDigestOf: () => '0123456789abcdef' });
    const person = await started({ policy: hidingPolicy(() => hidden), declaredTypesOf });
    const before = await person.me();
    const first = { pack: await person.capture(), file: await person.exported() };
    hidden = ['sprocket', 'gadget'];
    const again = { pack: await person.capture(), file: await person.exported() };
    const after = await person.me();

    expect([again.pack.replayed, again.file.replayed]).toEqual([true, true]);
    expect(tagsIn(again.pack.made)).toEqual({ ...before, reusable: false });
    expect(tagsIn(again.file.made)).toEqual({ ...before, reusable: false });
    expect(tagsIn(first.pack.made)).toEqual(before);
    expect(after.allowanceTag).not.toBe(before.allowanceTag);
    expect(after.reusable).toBe(false);
    await person.rig.stop();
  });
});

describe('with no sign-in', () => {
  it('adds nothing to the application’s own answers', async () => {
    const plain = await started({});
    for (const [answer, tags] of Object.entries(await plain.answers())) expect({ answer, tags }).toEqual({ answer, tags: {} });
    await plain.rig.stop();
  });
});
