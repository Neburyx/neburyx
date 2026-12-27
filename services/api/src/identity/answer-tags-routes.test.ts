import { rmSync } from 'node:fs';
import { meResponseSchema, type AnswerTags, type ProfileExtension } from '@neburyx/contracts';
import { createCaptureRoute, createListRoutes, createPackReadRoute } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testSigner } from '@neburyx/ee-evidence/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { el, exportWebRoot, startExportRig } from '../testing/export-rig.js';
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

async function started(signedIn: boolean) {
  const rig = await startExportRig({ extension: evidence(), ...(signedIn ? { policy: versionedPolicy(() => 1) } : {}) });
  const investigation = await rig.open();
  const tagsIn = (said: object): AnswerTags => Object.fromEntries(Object.entries(said).filter(([field]) => ['allowanceTag', 'sourceTag', 'reusable'].includes(field)));
  const me = async (): Promise<AnswerTags> => tagsIn(meResponseSchema.parse((await rig.app.inject({ url: '/v1/me' })).json()).sources[0] ?? {});
  const answered = async (made: Promise<{ readonly statusCode: number; json(): unknown }>): Promise<Record<string, unknown>> => {
    const response = await made;
    expect(response.statusCode, JSON.stringify(response.json())).toBeLessThan(300);
    return response.json() as Record<string, unknown>;
  };
  const get = (url: string) => answered(rig.app.inject({ url }));
  const rows = async (url: string): Promise<AnswerTags> => tagsIn(((await get(url))['items'] as object[])[0] ?? {});
  const capture = () => answered(rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { ...json, 'idempotency-key': 'tags-capture-key-000001' }, payload: JSON.stringify(view) }));
  const exported = () => answered(rig.create(investigation.id, { kind: 'view', format: 'json', ...view }, 'tags-export-key-000001'));
  const answers = async (): Promise<Record<string, AnswerTags>> => {
    const made = await capture();
    return {
      'the list of recent investigations': await rows('/v1/investigations'),
      'a prepared export': tagsIn(await exported()),
      'a captured evidence pack': tagsIn(made),
      'the list of evidence packs': await rows('/v1/evidence-packs'),
      'the list of an investigation’s packs': await rows(`/v1/investigations/${investigation.id}/evidence-packs`),
      'an open evidence pack': tagsIn(await get(`/v1/evidence-packs/${String(made['packId'])}`)),
    };
  };
  return { rig, me, answers, capture, exported, tagsIn };
}

describe('what the application’s own answers say of their source to a signed-in person', () => {
  let started_: Awaited<ReturnType<typeof started>>;
  beforeAll(async () => {
    started_ = await started(true);
  });
  afterAll(async () => {
    await started_.rig.stop();
  });

  it('is what /v1/me says of the source, on each answer the page keeps', async () => {
    const me = await started_.me();
    expect(Object.keys(me).toSorted()).toEqual(['allowanceTag', 'reusable', 'sourceTag']);
    for (const [answer, tags] of Object.entries(await started_.answers())) expect({ answer, tags }).toEqual({ answer, tags: me });
  });

  it('is said again by a replay of an export and of a capture', async () => {
    const me = await started_.me();
    expect(started_.tagsIn(await started_.exported())).toEqual(me);
    expect(started_.tagsIn(await started_.capture())).toEqual(me);
  });
});

describe('with no sign-in', () => {
  it('adds nothing to the application’s own answers', async () => {
    const plain = await started(false);
    for (const [answer, tags] of Object.entries(await plain.answers())) expect({ answer, tags }).toEqual({ answer, tags: {} });
    await plain.rig.stop();
  });
});
